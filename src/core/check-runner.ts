/**
 * @oxog/health - Check Runner
 *
 * Execute health checks with timeout, retry, and parallel execution support.
 * @packageDocumentation
 */

import type { CheckConfig, CheckResult } from '../types.js';
import { timeout, sleep, mapLimit } from '../utils/promise.js';
import { measureTime } from '../utils/time.js';
import {
  CheckTimeoutError,
  CheckFailedError,
  checkTimeout,
  checkFailed,
  redactSecrets,
} from '../errors.js';

const VALID_STATUSES: ReadonlySet<unknown> = new Set(['healthy', 'unhealthy', 'degraded']);

/** Normalize a retry count: negative, fractional or non-numeric values are clamped. */
function retryCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

// ============================================================================
// Types
// ============================================================================

/**
 * Check execution result.
 */
export interface RunResult {
  /** Check name */
  name: string;
  /** Check result */
  result: CheckResult;
  /** Execution time in milliseconds */
  duration: number;
  /** Number of attempts */
  attempts: number;
}

/**
 * Check execution options.
 */
export interface RunOptions {
  /** Global timeout in milliseconds */
  timeout?: number;
  /** Global retry count */
  retries?: number;
  /** Run checks in parallel (default: true) */
  parallel?: boolean;
  /** Stop on first failure */
  stopOnFailure?: boolean;
  /**
   * Maximum number of checks executed at the same time when `parallel` is
   * true (default: unlimited).
   */
  concurrency?: number;
}

// ============================================================================
// Check Runner Class
// ============================================================================

/**
 * Executes health checks with configurable timeout, retry, and concurrency.
 *
 * @example
 * ```typescript
 * const runner = new CheckRunner({ timeout: 5000, retries: 2 });
 * const result = await runner.run('database', { handler: () => db.ping() });
 * ```
 */
export class CheckRunner {
  private defaultTimeout: number;
  private defaultRetries: number;

  /**
   * Create a new check runner.
   *
   * @param options - Default options
   */
  constructor(options: Partial<RunOptions> = {}) {
    this.defaultTimeout = options.timeout ?? 5000;
    this.defaultRetries = options.retries ?? 2;
  }

  /**
   * Run a single health check.
   *
   * @param name - Check name
   * @param config - Check configuration
   * @returns Execution result
   *
   * @example
   * ```typescript
   * const result = await runner.run('database', {
   *   handler: () => db.ping(),
   *   timeout: 10000,
   *   retries: 3
   * });
   * ```
   */
  async run(name: string, config: CheckConfig): Promise<RunResult> {
    const timeoutMs = config.timeout ?? this.defaultTimeout;
    const retries = retryCount(config.retries ?? this.defaultRetries);

    const counter = { attempts: 0 };
    const { result, time: duration } = await measureTime(() =>
      this.executeWithRetry(name, config.handler, timeoutMs, retries, counter)
    );

    return {
      name,
      result,
      duration,
      attempts: counter.attempts,
    };
  }

  /**
   * Run a single health check and never reject: a check that throws, rejects
   * or times out is reported as an `unhealthy` result carrying the error
   * message (with credentials in URLs/connection strings redacted).
   *
   * @param name - Check name
   * @param config - Check configuration
   * @returns Execution result
   */
  async runSafe(name: string, config: CheckConfig): Promise<RunResult> {
    const timeoutMs = config.timeout ?? this.defaultTimeout;
    const retries = retryCount(config.retries ?? this.defaultRetries);
    const counter = { attempts: 0 };
    const start = Date.now();
    try {
      const result = await this.executeWithRetry(
        name,
        config.handler,
        timeoutMs,
        retries,
        counter
      );
      return { name, result, duration: Date.now() - start, attempts: counter.attempts };
    } catch (error) {
      const duration = Date.now() - start;
      return {
        name,
        result: {
          status: 'unhealthy',
          // executeWithRetry only throws CheckTimeoutError / CheckFailedError.
          error: redactSecrets((error as Error).message),
          latency: duration,
        },
        duration,
        attempts: counter.attempts,
      };
    }
  }

  /**
   * Run multiple health checks.
   *
   * @param checks - Map of check names to configurations
   * @param options - Execution options
   * @returns Map of results
   *
   * @example
   * ```typescript
   * const results = await runner.runAll({
   *   database: { handler: () => db.ping() },
   *   redis: { handler: () => redis.ping() }
   * }, { parallel: true });
   * ```
   */
  async runAll(
    checks: Map<string, CheckConfig>,
    options: RunOptions = {}
  ): Promise<Map<string, RunResult>> {
    const { parallel = true, stopOnFailure = false, concurrency } = options;
    const results = new Map<string, RunResult>();

    if (parallel) {
      // Failing checks are reported as unhealthy results instead of being
      // dropped from the result map.
      const limit = concurrency && concurrency > 0 ? concurrency : checks.size;
      const entries = Array.from(checks.entries());
      const settled = await mapLimit(entries, Math.max(1, limit), ([name, config]) =>
        this.runSafe(name, config)
      );
      for (const result of settled) {
        results.set(result.name, result);
      }
    } else {
      // Run checks sequentially
      for (const [name, config] of checks) {
        const result = await this.runSafe(name, config);
        results.set(name, result);
        if (stopOnFailure && result.result.status === 'unhealthy') {
          break;
        }
      }
    }

    return results;
  }

  /**
   * Run checks in parallel with a concurrency limit.
   *
   * @param checks - Map of check names to configurations
   * @param concurrency - Maximum concurrent checks
   * @param options - Execution options
   * @returns Map of results
   */
  async runWithConcurrency(
    checks: Map<string, CheckConfig>,
    concurrency: number,
    options: RunOptions = {}
  ): Promise<Map<string, RunResult>> {
    return this.runAll(checks, { ...options, parallel: true, concurrency });
  }

  /**
   * Run a health check once without retry.
   *
   * @param name - Check name
   * @param handler - Check handler
   * @param timeoutMs - Timeout in milliseconds
   * @returns Check result
   */
  async runOnce(
    name: string,
    handler: CheckConfig['handler'],
    timeoutMs: number
  ): Promise<CheckResult> {
    try {
      const result = await timeout(
        this.executeHandler(handler),
        timeoutMs,
        checkTimeout(name, timeoutMs)
      );
      return this.normalizeResult(result);
    } catch (error) {
      if (error instanceof CheckTimeoutError || error instanceof CheckFailedError) {
        throw error;
      }
      throw checkFailed(name, error instanceof Error ? error : new Error(String(error)));
    }
  }

  // ============================================================================
  // Private Methods
  // ============================================================================

  /**
   * Execute a handler with retry logic.
   */
  private async executeWithRetry(
    name: string,
    handler: CheckConfig['handler'],
    timeoutMs: number,
    retries: number,
    counter: { attempts: number } = { attempts: 0 }
  ): Promise<CheckResult> {
    let attempts = 0;
    let lastError: Error | undefined;

    while (attempts <= retries) {
      attempts++;
      counter.attempts = attempts;

      try {
        const result = await this.runOnce(name, handler, timeoutMs);
        return result;
      } catch (error) {
        lastError = error as Error;

        // A timed-out check is not retried: retrying would multiply the time a
        // hanging dependency can hold up the health endpoint.
        if (error instanceof CheckTimeoutError) {
          throw error;
        }

        if (attempts <= retries) {
          // Wait before retrying
          await sleep(100 * attempts);
        }
      }
    }

    // runOnce already wraps failures in CheckFailedError; do not wrap twice.
    throw lastError as Error;
  }

  /**
   * Execute a handler and return the result.
   */
  private async executeHandler(
    handler: CheckConfig['handler']
  ): Promise<unknown> {
    return await handler();
  }

  /**
   * Normalize a handler result to CheckResult format.
   */
  private normalizeResult(result: unknown): CheckResult {
    if (result === false) {
      return { status: 'unhealthy' };
    }

    // A handler that resolves with an explicit CheckResult keeps its status.
    if (
      result !== null &&
      typeof result === 'object' &&
      VALID_STATUSES.has((result as { status?: unknown }).status)
    ) {
      return result as CheckResult;
    }

    // Any other resolved value (undefined, true, 'PONG', a driver response
    // object, ...) means the check completed without throwing: healthy.
    // Such values are not echoed into the response.
    return { status: 'healthy' };
  }
}

// ============================================================================
// Factory Functions
// ============================================================================

/**
 * Create a new check runner with default options.
 *
 * @example
 * ```typescript
 * const runner = createCheckRunner({ timeout: 5000 });
 * ```
 */
export function createCheckRunner(options?: Partial<RunOptions>): CheckRunner {
  return new CheckRunner(options);
}

/**
 * Create a simple check runner that executes checks once without retry.
 *
 * @example
 * ```typescript
 * const result = await simpleCheck(handler, 5000);
 * ```
 */
export async function simpleCheck(
  handler: CheckConfig['handler'],
  timeoutMs: number
): Promise<CheckResult> {
  const runner = new CheckRunner({ retries: 0 });
  return runner.runOnce('anonymous', handler, timeoutMs);
}

/**
 * Run multiple checks in parallel.
 *
 * @example
 * ```typescript
 * const results = await runChecks([
 *   { name: 'db', handler: () => db.ping(), timeout: 5000 },
 *   { name: 'redis', handler: () => redis.ping(), timeout: 3000 }
 * ]);
 * ```
 */
export async function runChecks(
  checks: Array<{ name: string; config: CheckConfig }>,
  options: RunOptions = {}
): Promise<Map<string, RunResult>> {
  const runner = createCheckRunner(options);
  const checksMap = new Map<string, CheckConfig>();

  for (const check of checks) {
    checksMap.set(check.name, check.config);
  }

  return runner.runAll(checksMap, options);
}
