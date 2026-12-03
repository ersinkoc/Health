/**
 * @oxog/health - Runner Plugin
 *
 * Core plugin that provides health check execution engine.
 * @packageDocumentation
 */

import type { Plugin, HealthContext, CheckConfig, CheckResult } from '../../types.js';
import type { RunOptions } from '../../core/check-runner.js';
import { createCheckRunner } from '../../core/check-runner.js';
import { IntervalParser } from '../../core/interval-parser.js';
import { redactSecrets } from '../../errors.js';
import { getOwn, setOwn } from '../../utils/object.js';

// ============================================================================
// Types
// ============================================================================

// Interval timers per kernel context, so destroying one kernel does not stop
// the checks of another kernel that uses the same plugin object.
const contextIntervals = new WeakMap<object, Set<ReturnType<typeof setInterval>>>();
const allIntervals = new Set<ReturnType<typeof setInterval>>();

/** Largest delay accepted by setInterval (about 24.8 days). */
const MAX_TIMER_DELAY = 2_147_483_647;

function clearIntervals(context?: object): void {
  const timers = context ? contextIntervals.get(context) : allIntervals;
  if (!timers) {
    return;
  }
  for (const timer of Array.from(timers)) {
    clearInterval(timer);
    allIntervals.delete(timer);
  }
  if (context) {
    contextIntervals.delete(context);
  } else {
    allIntervals.clear();
  }
}

/**
 * Extended context with runner methods.
 */
interface RunnerContext extends HealthContext {
  runner: {
    run: (name: string, config: CheckConfig) => Promise<{ result: CheckResult; duration: number }>;
    runAll: (
      checks: Map<string, CheckConfig>,
      options?: RunOptions
    ) => Promise<Map<string, { result: CheckResult; duration: number }>>;
  };
  intervalParser: IntervalParser;
}

// ============================================================================
// Plugin
// ============================================================================

/**
 * Runner plugin that executes health checks.
 *
 * This plugin is responsible for:
 * - Executing health checks with timeout and retry
 * - Managing check intervals
 * - Collecting check results
 *
 * @example
 * ```typescript
 * const kernel = createHealthKernel({ port: 9000 });
 * kernel.use(httpPlugin);
 * kernel.use(runnerPlugin);
 * ```
 */
export const runnerPlugin: Plugin<HealthContext> = {
  name: 'runner',
  version: '1.0.0',
  dependencies: [],

  install(kernel) {
    const context = kernel.getContext() as RunnerContext;

    // Create check runner
    const runner = createCheckRunner({
      timeout: context.options.timeout ?? 5000,
      retries: context.options.retries ?? 2,
    });

    // Create interval parser
    const intervalParser = new IntervalParser();

    // Store in context
    context.runner = {
      run: async (name: string, config: CheckConfig) => {
        const startTime = Date.now();
        const result = await runner.run(name, config);
        return {
          result: result.result,
          duration: Date.now() - startTime,
        };
      },
      runAll: async (checks: Map<string, CheckConfig>, options?: RunOptions) => {
        const results = await runner.runAll(checks, options);
        const withDuration = new Map<string, { result: CheckResult; duration: number }>();

        for (const [name, runResult] of results) {
          withDuration.set(name, {
            result: runResult.result,
            duration: runResult.duration,
          });
        }

        return withDuration;
      },
    };

    context.intervalParser = intervalParser;

    kernel.emit('runner:installed', { runner, intervalParser });
  },

  onInit(context: HealthContext) {
    const runnerContext = context as RunnerContext;

    // Register checks from options
    const checks = runnerContext.options.checks;
    if (checks) {
      for (const [name, check] of Object.entries(checks)) {
        const config = normalizeCheckConfig(check, {
          timeout: runnerContext.options.timeout ?? 5000,
          retries: runnerContext.options.retries ?? 2,
        });
        runnerContext.checks.set(name, config);
      }
    }

    // Start interval checks
    startIntervalChecks(runnerContext);

    runnerContext.logger.info(`Runner plugin initialized with ${runnerContext.checks.size} checks`);
  },

  onDestroy(context?: HealthContext) {
    // Clear the interval timers of the kernel being destroyed (all timers
    // when called without a context, as in previous versions).
    clearIntervals(context);
  },
};

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Normalize check configuration.
 */
function normalizeCheckConfig(
  check: CheckConfig['handler'] | CheckConfig,
  options: { timeout: number; retries: number }
): CheckConfig {
  if (typeof check === 'function') {
    return {
      handler: check,
      timeout: options.timeout,
      retries: options.retries,
      critical: false,
    };
  }

  return {
    handler: check.handler,
    timeout: check.timeout ?? options.timeout,
    retries: check.retries ?? options.retries,
    critical: check.critical ?? false,
    weight: check.weight,
    interval: check.interval,
  };
}

/**
 * Start interval-based checks.
 */
function startIntervalChecks(context: RunnerContext): void {
  const globalInterval = context.options.interval ?? '30s';
  const globalIntervalMs = context.intervalParser.parse(globalInterval).milliseconds;
  const timers = contextIntervals.get(context) ?? new Set<ReturnType<typeof setInterval>>();
  contextIntervals.set(context, timers);

  for (const [name, config] of context.checks) {
    const intervalMs = Math.min(
      config.interval !== undefined
        ? context.intervalParser.parse(config.interval).milliseconds
        : globalIntervalMs,
      MAX_TIMER_DELAY
    );

    // An interval of 0 disables periodic execution for the check.
    if (intervalMs <= 0) {
      continue;
    }

    let running = false;
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the callback catches every error, so its promise never rejects
    const timer = setInterval(async () => {
      // Do not start a new run while the previous one is still pending.
      if (running) {
        return;
      }
      running = true;
      try {
        const result = await context.runner.run(name, config);
        // A run that settles after the kernel was destroyed (its timer
        // cleared) must not publish a result or a check:completed event.
        if (!allIntervals.has(timer)) {
          return;
        }
        recordResult(context, name, result.result, result.duration);
      } catch (error) {
        if (!allIntervals.has(timer)) {
          return;
        }
        // A failing check is recorded as unhealthy instead of keeping its
        // previous (possibly healthy) result.
        // runner.run only rejects with CheckTimeoutError / CheckFailedError.
        const message = redactSecrets((error as Error).message);
        recordResult(context, name, { status: 'unhealthy', error: message }, 0);
        context.logger.error(`Check '${name}' failed:`, message);
      } finally {
        running = false;
      }
    }, intervalMs);
    timer.unref?.();

    timers.add(timer);
    allIntervals.add(timer);
  }
}

function recordResult(
  context: RunnerContext,
  name: string,
  result: CheckResult,
  duration: number
): void {
  const config = context.checks.get(name);
  const stored: CheckResult = {
    ...result,
    critical: config?.critical ?? result.critical,
    weight: config?.weight ?? result.weight,
  };
  context.results.set(name, stored);
  setOwn(context.metrics.checks, name, updateMetrics(getOwn(context.metrics.checks, name), stored));
  // Feeds the history plugin and any other listener.
  context.events.emit('check:completed', { name, result: stored, duration });
}

function updateMetrics(
  metrics:
    | {
        success: number;
        failure: number;
        avgLatency: number;
        lastLatency: number;
        lastStatus: 'healthy' | 'unhealthy' | 'degraded';
      }
    | undefined,
  result: CheckResult
): {
  success: number;
  failure: number;
  avgLatency: number;
  lastLatency: number;
  lastStatus: 'healthy' | 'unhealthy' | 'degraded';
} {
  const was = metrics || {
    success: 0,
    failure: 0,
    avgLatency: 0,
    lastLatency: 0,
    lastStatus: 'healthy' as const,
  };

  const latency = result.latency || 0;
  const isSuccess = result.status === 'healthy';

  return {
    success: was.success + (isSuccess ? 1 : 0),
    failure: was.failure + (isSuccess ? 0 : 1),
    avgLatency: Math.round(
      (was.avgLatency * (was.success + was.failure) + latency) / (was.success + was.failure + 1)
    ),
    lastLatency: latency,
    lastStatus: result.status,
  };
}

// ============================================================================
// Plugin Factory
// ============================================================================

/**
 * Create a runner plugin instance with custom options.
 *
 * @example
 * ```typescript
 * const myRunnerPlugin = runnerPluginWithOptions({
 *   timeout: 10000,
 *   retries: 3
 * });
 * kernel.use(myRunnerPlugin);
 * ```
 */
export function runnerPluginWithOptions(options: {
  timeout?: number;
  retries?: number;
}): Plugin<HealthContext> {
  return {
    name: 'runner',
    version: '1.0.0',
    dependencies: [],

    install(kernel) {
      const context = kernel.getContext();
      const runner = createCheckRunner({
        timeout: options.timeout ?? context.options.timeout,
        retries: options.retries ?? context.options.retries,
      });

      const intervalParser = new IntervalParser();

      (context as RunnerContext).runner = {
        run: async (name: string, config: CheckConfig) => {
          const result = await runner.run(name, config);
          return { result: result.result, duration: result.duration };
        },
        runAll: async (checks: Map<string, CheckConfig>, opts?: RunOptions) => {
          const results = await runner.runAll(checks, opts);
          const withDuration = new Map<string, { result: CheckResult; duration: number }>();

          for (const [name, runResult] of results) {
            withDuration.set(name, { result: runResult.result, duration: runResult.duration });
          }

          return withDuration;
        },
      };

      (context as RunnerContext).intervalParser = intervalParser;
    },
  };
}
