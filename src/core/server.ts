/**
 * @oxog/health - HTTP Server
 *
 * Zero-dependency HTTP server for health check endpoints.
 * @packageDocumentation
 */

import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, ServerResponse, Server as HttpServer } from 'node:http';
import type {
  ServeOptions,
  HealthServer,
  HealthStatus,
  CheckHandler,
  CheckConfig,
} from '../types.js';
import { type Router, createRouter } from './router.js';
import { type CheckRunner, createCheckRunner } from './check-runner.js';
import type { RunResult } from './check-runner.js';
import { type Aggregator, createAggregator } from './aggregator.js';
import { IntervalParser } from './interval-parser.js';
import { json, text, notFound, error as httpError } from '../utils/http.js';
import { mapLimit } from '../utils/promise.js';
import { ServerError } from '../errors.js';
import { formatPrometheusMetrics } from '../plugins/optional/metrics.js';

// ============================================================================
// Default Values
// ============================================================================

const DEFAULTS: Required<ServeOptions> = {
  port: 9000,
  host: '0.0.0.0',
  basePath: '/',
  timeout: 5000,
  retries: 2,
  interval: '30s',
  checks: {},
  thresholds: { healthy: 80, degraded: 50 },
  concurrency: 0,
  cacheTtl: 0,
};

/** Largest delay accepted by setInterval/setTimeout (about 24.8 days). */
const MAX_TIMER_DELAY = 2_147_483_647;

// ============================================================================
// Health Server Implementation
// ============================================================================

/**
 * Health check HTTP server implementation.
 *
 * @example
 * ```typescript
 * const server = new HealthServer({
 *   port: 9000,
 *   host: '0.0.0.0',
 *   checks: {
 *     database: () => db.ping()
 *   }
 * });
 *
 * await server.start();
 * console.log('Server running on http://0.0.0.0:9000');
 * await server.close();
 * ```
 */
export class HealthServerImpl implements HealthServer {
  private server: HttpServer | null = null;
  private router: Router;
  private runner: CheckRunner;
  private aggregator: Aggregator;
  private intervalParser: IntervalParser;
  private checks: Map<string, CheckConfig> = new Map();
  private checkResults: Map<string, RunResult> = new Map();
  private checkIntervals: Map<string, ReturnType<typeof setInterval>> = new Map();
  private executions: Map<string, number> = new Map();
  private inflight: Map<string, { config: CheckConfig; run: Promise<void> }> = new Map();
  private abortStart: (() => void) | null = null;
  private refreshing: Promise<void> | null = null;
  private lastRefresh = 0;
  private closing = false;
  private options: Required<ServeOptions>;
  private _startTime: Date = new Date();

  /**
   * Create a new health server.
   *
   * @param options - Server configuration
   */
  constructor(options: ServeOptions) {
    this.options = this.mergeDefaults(options);
    this.router = createRouter({ basePath: this.options.basePath });
    this.runner = createCheckRunner({
      timeout: this.options.timeout,
      retries: this.options.retries,
    });
    this.aggregator = createAggregator(this.options.thresholds);
    this.intervalParser = new IntervalParser();
    this._startTime = new Date();

    this.setupRoutes();
    this.registerChecks(this.options.checks);
  }

  /**
   * Get the server port.
   */
  get port(): number {
    const address = this.server?.address();
    return address && typeof address === 'object' ? address.port : this.options.port;
  }

  /**
   * Get the server host.
   */
  get host(): string {
    return this.options.host;
  }

  /**
   * Get the server start time.
   */
  get startTime(): Date {
    return this._startTime;
  }

  /**
   * Start the HTTP server.
   */
  async start(): Promise<void> {
    if (this.server) {
      throw new ServerError('Server is already started');
    }

    this.closing = false;

    return new Promise((resolve, reject) => {
      const server = this.createServer();
      this.server = server;

      const settle = (): void => {
        server.off('listening', onListening);
        server.off('error', onError);
        this.abortStart = null;
      };
      const onError = (error: Error): void => {
        settle();
        this.server = null;
        reject(new ServerError(`Failed to start server: ${error.message}`, error));
      };
      const onListening = (): void => {
        settle();
        this._startTime = new Date();
        this.startIntervalChecks();
        resolve();
      };
      // close() before the server is listening cancels the listen; settle the
      // start() promise instead of leaving it pending forever.
      this.abortStart = (): void => {
        settle();
        reject(new ServerError('Server was closed before it started listening'));
      };

      server.once('error', onError);
      server.once('listening', onListening);

      server.listen({
        port: this.options.port,
        host: this.options.host,
      });
    });
  }

  /**
   * Close the server gracefully.
   *
   * While closing, `/ready` answers 503 to requests on already-open
   * connections; interval timers are cleared and idle keep-alive connections
   * are closed so the process can exit.
   */
  async close(): Promise<void> {
    this.closing = true;
    this.stopIntervalChecks();

    const server = this.server;
    if (!server) {
      return;
    }
    this.abortStart?.();

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      // Node < 19 keeps idle keep-alive sockets open until they time out.
      server.closeIdleConnections?.();
    });
    this.server = null;
  }

  /**
   * Register a health check.
   */
  register(name: string, check: CheckHandler | CheckConfig): void {
    const config = this.normalizeCheckConfig(check);
    this.unregister(name);
    this.checks.set(name, config);

    // If server is running, schedule and run the check immediately
    if (this.server) {
      this.scheduleCheck(name, config);
      void this.runCheck(name, config);
    }
  }

  /**
   * Unregister a health check.
   */
  unregister(name: string): boolean {
    const existed = this.checks.has(name);
    this.checks.delete(name);
    // A run started before this change does not cover the new set of checks.
    this.refreshing = null;
    this.lastRefresh = 0;
    this.checkResults.delete(name);
    this.executions.delete(name);

    // Clear interval if exists
    const interval = this.checkIntervals.get(name);
    if (interval) {
      clearInterval(interval);
      this.checkIntervals.delete(name);
    }

    return existed;
  }

  /**
   * List all registered checks.
   */
  list(): string[] {
    return Array.from(this.checks.keys());
  }

  /**
   * Get current health status.
   *
   * Concurrent callers share a single run of the checks; with `cacheTtl` set,
   * results younger than the TTL are served without running the checks again.
   */
  async status(): Promise<HealthStatus> {
    await this.refresh();

    const results = new Map<string, RunResult>();
    for (const name of this.checks.keys()) {
      const result = this.checkResults.get(name);
      if (result) {
        results.set(name, result);
      }
    }

    return this.aggregator.aggregate(results, process.uptime());
  }

  // ============================================================================
  // Private Methods
  // ============================================================================

  /**
   * Merge options with defaults.
   */
  private mergeDefaults(options: ServeOptions): Required<ServeOptions> {
    return {
      port: options.port ?? DEFAULTS.port,
      host: options.host ?? DEFAULTS.host,
      basePath: options.basePath ?? DEFAULTS.basePath,
      timeout: options.timeout ?? DEFAULTS.timeout,
      retries: options.retries ?? DEFAULTS.retries,
      interval: options.interval ?? DEFAULTS.interval,
      checks: options.checks ?? DEFAULTS.checks,
      thresholds: options.thresholds ?? DEFAULTS.thresholds,
      concurrency: options.concurrency ?? DEFAULTS.concurrency,
      cacheTtl: options.cacheTtl ?? DEFAULTS.cacheTtl,
    };
  }

  /**
   * Create the HTTP server.
   */
  private createServer(): HttpServer {
    return createHttpServer((req: IncomingMessage, res: ServerResponse) => {
      this.handleRequest(req, res);
    });
  }

  /**
   * Setup routes.
   */
  private setupRoutes(): void {
    const basePath = this.options.basePath.endsWith('/')
      ? this.options.basePath
      : `${this.options.basePath}/`;

    const healthHandler = async (_req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const status = await this.status();
      json(res, status, status.status === 'unhealthy' ? 503 : 200);
    };

    // Health endpoint (503 when unhealthy so load balancers can act on it)
    this.router.get(`${basePath}health`, healthHandler);

    // Readiness probe
    this.router.get(`${basePath}ready`, async (_req, res) => {
      const status = await this.status();
      if (this.closing) {
        json(res, { ready: false, reason: 'shutting down' }, 503);
        return;
      }
      const unhealthy = Object.entries(status.checks)
        .filter(([, check]) => check.status === 'unhealthy')
        .map(([name]) => name);
      const criticalFailed = unhealthy.filter((name) => this.checks.get(name)?.critical);

      if (status.status === 'unhealthy') {
        json(
          res,
          { ready: false, failed: criticalFailed.length > 0 ? criticalFailed : unhealthy },
          503
        );
      } else {
        json(res, { ready: true });
      }
    });

    // Liveness probe
    this.router.get(`${basePath}live`, (_req, res) => {
      json(res, {
        alive: true,
        uptime: Math.floor(process.uptime()),
      });
    });

    // Metrics endpoint
    this.router.get(`${basePath}metrics`, async (req, res) => {
      const status = await this.status();
      const accept = req.headers.accept;

      if (accept && accept.includes('application/json')) {
        json(res, this.formatJsonMetrics(status));
      } else {
        text(res, formatPrometheusMetrics(status, this.executions));
      }
    });

    // Status alias for health
    this.router.get(`${basePath}status`, healthHandler);
  }

  /**
   * Handle incoming requests.
   */
  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    // Health responses must never be served from a cache.
    res.setHeader('Cache-Control', 'no-store');

    // Handle preflight
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Try to handle with router
    const handled = this.router.handle(req, res);

    if (!handled) {
      // A known endpoint asked with another method: 405, not 404.
      if (this.router.matchAny(req.url || '/')) {
        res.setHeader('Allow', 'GET, HEAD');
        httpError(res, 405, 'Method Not Allowed');
        return;
      }
      notFound(res, 'Not Found');
    }
  }

  /**
   * Register checks from options.
   */
  private registerChecks(checks: Record<string, CheckHandler | CheckConfig>): void {
    for (const [name, check] of Object.entries(checks)) {
      this.register(name, check);
    }
  }

  /**
   * Normalize check configuration.
   */
  private normalizeCheckConfig(check: CheckHandler | CheckConfig): CheckConfig {
    if (typeof check === 'function') {
      return {
        handler: check,
        timeout: this.options.timeout,
        retries: this.options.retries,
        critical: false,
      };
    }

    return {
      handler: check.handler,
      timeout: check.timeout ?? this.options.timeout,
      retries: check.retries ?? this.options.retries,
      critical: check.critical ?? false,
      weight: check.weight,
      interval: check.interval,
    };
  }

  /**
   * Run a single check. Overlapping calls for the same check share one run,
   * so a slow check is never executed more than once at a time.
   */
  private runCheck(name: string, config: CheckConfig): Promise<void> {
    // Only a run of this very config is shared: a run of a check that was
    // replaced meanwhile discards its result and must not stand in for it.
    const pending = this.inflight.get(name);
    if (pending?.config === config) {
      return pending.run;
    }

    const run = this.runner
      .runSafe(name, config)
      .then((runResult) => {
        // Ignore results of a check that was unregistered/replaced meanwhile.
        if (this.checks.get(name) !== config) {
          return;
        }
        this.executions.set(name, (this.executions.get(name) ?? 0) + 1);
        this.checkResults.set(name, {
          ...runResult,
          result: {
            ...runResult.result,
            critical: config.critical,
            weight: config.weight ?? runResult.result.weight,
          },
        });
      })
      .finally(() => {
        if (this.inflight.get(name)?.run === run) {
          this.inflight.delete(name);
        }
      });

    this.inflight.set(name, { config, run });
    return run;
  }

  /**
   * Run all checks once (bounded by the `concurrency` option), sharing the
   * run between concurrent callers and honouring `cacheTtl`.
   */
  private refresh(): Promise<void> {
    const ttl = this.options.cacheTtl;
    if (
      ttl > 0 &&
      this.lastRefresh > 0 &&
      Date.now() - this.lastRefresh < ttl &&
      Array.from(this.checks.keys()).every((name) => this.checkResults.has(name))
    ) {
      return Promise.resolve();
    }

    if (!this.refreshing) {
      const entries = Array.from(this.checks.entries());
      const limit = this.options.concurrency > 0 ? this.options.concurrency : entries.length;
      const refreshing: Promise<void> = mapLimit(entries, limit, ([name, config]) =>
        this.runCheck(name, config)
      )
        .then(() => {
          this.lastRefresh = Date.now();
        })
        .finally(() => {
          if (this.refreshing === refreshing) {
            this.refreshing = null;
          }
        });
      this.refreshing = refreshing;
    }

    return this.refreshing;
  }

  /**
   * Resolve a check interval in milliseconds (0 disables the timer).
   */
  private intervalMs(config: CheckConfig): number {
    const value = config.interval ?? this.options.interval;
    const ms = this.intervalParser.parse(value).milliseconds;
    return Math.min(ms, MAX_TIMER_DELAY);
  }

  /**
   * Schedule the interval timer of one check.
   */
  private scheduleCheck(name: string, config: CheckConfig): void {
    // register() unregisters (and clears the timer of) a previous check first,
    // but a check registered while start() is pending is scheduled again once
    // the server is listening: never orphan the earlier timer.
    const previous = this.checkIntervals.get(name);
    if (previous) {
      clearInterval(previous);
      this.checkIntervals.delete(name);
    }
    const ms = this.intervalMs(config);
    if (ms <= 0) {
      return;
    }

    const timer = setInterval(() => {
      void this.runCheck(name, config);
    }, ms);
    // The HTTP server keeps the process alive; the timers must not.
    timer.unref?.();
    this.checkIntervals.set(name, timer);
  }

  /**
   * Start interval-based checks.
   */
  private startIntervalChecks(): void {
    for (const [name, config] of this.checks) {
      this.scheduleCheck(name, config);
    }

    // Run all checks on startup
    void this.refresh();
  }

  /**
   * Stop all interval checks.
   */
  private stopIntervalChecks(): void {
    for (const interval of this.checkIntervals.values()) {
      clearInterval(interval);
    }
    this.checkIntervals.clear();
  }

  /**
   * Format metrics as JSON.
   */
  private formatJsonMetrics(status: HealthStatus): object {
    return {
      uptime: status.uptime,
      score: status.score,
      status: status.status,
      checks: Object.fromEntries(
        Object.entries(status.checks).map(([name, check]) => [
          name,
          {
            status: check.status,
            latency: check.latency,
            lastCheck: check.lastCheck,
            total: this.executions.get(name) ?? 0,
          },
        ])
      ),
    };
  }
}

// ============================================================================
// Factory Functions
// ============================================================================

/**
 * Create and start a health server.
 *
 * @example
 * ```typescript
 * const server = await serve({
 *   port: 9000,
 *   checks: {
 *     database: () => db.ping()
 *   }
 * });
 * ```
 */
export async function serve(options: ServeOptions): Promise<HealthServer> {
  const server = new HealthServerImpl(options);
  await server.start();
  return server;
}

/**
 * Create a health server without starting it.
 *
 * @example
 * ```typescript
 * const server = createServer({
 *   port: 9000,
 *   checks: { database: () => db.ping() }
 * });
 * await server.start();
 * ```
 */
export function createServer(options: ServeOptions): HealthServer {
  return new HealthServerImpl(options);
}
