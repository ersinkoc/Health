/**
 * @oxog/health - Regression tests for the 1.1.0 hardening release.
 *
 * Every test here failed against 1.0.1. Servers bind to 127.0.0.1 on an
 * ephemeral port; nothing touches the network beyond loopback.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { health, serve, createServer, createCheckRunner, VERSION } from '../../src/index.js';
import { createHealthKernel } from '../../src/kernel.js';
import { httpPlugin, httpPluginWithOptions } from '../../src/plugins/core/http.js';
import { runnerPlugin } from '../../src/plugins/core/runner.js';
import { historyPlugin } from '../../src/plugins/optional/history.js';
import { formatPrometheusMetrics } from '../../src/plugins/optional/metrics.js';
import { CheckTimeoutError, redactSecrets } from '../../src/errors.js';
import { mapLimit } from '../../src/utils/promise.js';
import { createTimer } from '../../src/utils/time.js';
import { checkCommand, main } from '../../src/plugins/optional/cli.js';
import type { HealthServer, HealthContext, Logger, ServeOptions } from '../../src/types.js';

const silentLogger: Logger = { info() {}, warn() {}, error() {}, debug() {} };

interface Reply {
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}

function get(port: number, path: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      })
      .on('error', reject);
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const servers: HealthServer[] = [];
async function start(options: Omit<ServeOptions, 'port'>): Promise<HealthServer> {
  const server = await serve({ host: '127.0.0.1', ...options, port: 0 });
  servers.push(server);
  return server;
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe('one-shot health.check()', () => {
  it('reports a throwing check as unhealthy instead of dropping it', async () => {
    const result = await health.check({
      checks: {
        ok: () => true,
        bad: () => {
          throw new Error('boom');
        },
      },
    });
    expect(Object.keys(result.checks).sort()).toEqual(['bad', 'ok']);
    expect(result.checks['bad']?.status).toBe('unhealthy');
    expect(result.checks['bad']?.error).toContain('boom');
    expect(result.healthy).toBe(false);
    expect(result.status).toBe('degraded');
  });

  it('honours critical checks', async () => {
    const result = await health.check({
      checks: {
        a: () => true,
        b: () => true,
        db: { handler: () => false, critical: true },
      },
    });
    expect(result.status).toBe('unhealthy');
  });

  it('honours configured weights', async () => {
    const result = await health.check({
      checks: {
        db: { handler: () => true, weight: 90 },
        cache: { handler: () => false, weight: 10 },
      },
    });
    expect(result.score).toBe(90);
    expect(result.status).toBe('healthy');
  });

  it('treats a resolved non-CheckResult value (e.g. "PONG") as healthy without echoing it', async () => {
    const result = await health.check({
      checks: { redis: () => Promise.resolve('PONG'), obj: () => ({ rows: [1] }) },
    });
    expect(result.status).toBe('healthy');
    expect(result.checks['redis']).toMatchObject({ status: 'healthy' });
    expect(JSON.stringify(result.checks)).not.toContain('PONG');
    expect(JSON.stringify(result.checks)).not.toContain('rows');
  });
});

describe('check runner timeouts and retries', () => {
  it('fails a hanging check with CheckTimeoutError after one attempt', async () => {
    const runner = createCheckRunner({ timeout: 80, retries: 2 });
    let attempts = 0;
    const started = Date.now();
    const error = await runner
      .run('hang', {
        handler: () => {
          attempts++;
          return new Promise(() => {});
        },
      })
      .catch((e: unknown) => e);
    const elapsed = Date.now() - started;

    expect(error).toBeInstanceOf(CheckTimeoutError);
    expect((error as CheckTimeoutError).code).toBe('CHECK_TIMEOUT');
    expect(attempts).toBe(1);
    expect(elapsed).toBeLessThan(400);
  });

  it('does not double-wrap failure messages and reports real attempt counts', async () => {
    const runner = createCheckRunner({ timeout: 1000, retries: 1 });
    const result = await runner.runSafe('db', {
      handler: () => {
        throw new Error('refused');
      },
    });
    expect(result.result.status).toBe('unhealthy');
    expect(result.result.error).toBe("Check 'db' failed: refused");
    expect(result.attempts).toBe(2);

    const ok = await runner.run('ok', { handler: () => true });
    expect(ok.attempts).toBe(1);
  });

  it('clears the timeout timer when the check succeeds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const runner = createCheckRunner({ timeout: 60_000, retries: 0 });
    await runner.run('fast', { handler: () => true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a hanging check cannot hang the endpoint beyond its timeout', async () => {
    const server = await start({
      timeout: 100,
      retries: 2,
      checks: { hang: () => new Promise(() => {}), ok: () => true },
    });
    const started = Date.now();
    const reply = await get(server.port, '/health');
    // 1.0.1 retried timed-out checks: 3 x 100ms + 300ms back-off.
    expect(Date.now() - started).toBeLessThan(450);
    const body = JSON.parse(reply.body);
    expect(body.checks.hang.status).toBe('unhealthy');
    expect(body.checks.hang.error).toContain('timed out after 100ms');
    expect(body.checks.ok.status).toBe('healthy');
  });
});

describe('concurrency helpers', () => {
  it('runWithConcurrency returns every result and respects the limit', async () => {
    const runner = createCheckRunner({ retries: 0 });
    let active = 0;
    let maxActive = 0;
    const slow = (ms: number) => async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await sleep(ms);
      active--;
      return true;
    };
    const checks = new Map([
      ['fast', { handler: () => true }],
      ['slow1', { handler: slow(30) }],
      ['slow2', { handler: slow(30) }],
      ['slow3', { handler: slow(30) }],
      ['slow4', { handler: slow(30) }],
    ]);
    const results = await runner.runWithConcurrency(checks, 2);
    expect([...results.keys()].sort()).toEqual(['fast', 'slow1', 'slow2', 'slow3', 'slow4']);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('mapLimit preserves order and bounds concurrency', async () => {
    let active = 0;
    let maxActive = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await sleep(n * 5);
      active--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(maxActive).toBe(2);
  });

  it('server checks run concurrently, bounded by the concurrency option', async () => {
    let active = 0;
    let maxActive = 0;
    const check = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await sleep(20);
      active--;
      return true;
    };
    const server = await start({
      concurrency: 2,
      checks: { a: check, b: check, c: check, d: check, e: check },
    });
    const status = await server.status();
    expect(Object.keys(status.checks)).toHaveLength(5);
    expect(maxActive).toBe(2);
  });
});

describe('HTTP endpoints', () => {
  it('weights configured on checks drive the score', async () => {
    const server = await start({
      retries: 0,
      checks: {
        db: { handler: () => true, weight: 90 },
        cache: { handler: () => false, weight: 10 },
      },
    });
    const body = JSON.parse((await get(server.port, '/health')).body);
    expect(body.score).toBe(90);
    expect(body.status).toBe('healthy');
  });

  it('GET /health answers 503 when unhealthy, 200 when degraded or healthy', async () => {
    const down = await start({
      retries: 0,
      checks: { db: { handler: () => false, critical: true } },
    });
    const reply = await get(down.port, '/health');
    expect(reply.status).toBe(503);
    expect(JSON.parse(reply.body).status).toBe('unhealthy');
    expect(reply.headers['cache-control']).toBe('no-store');

    const degraded = await start({ retries: 0, checks: { a: () => true, b: () => false } });
    const r2 = await get(degraded.port, '/health');
    expect(r2.status).toBe(200);
    expect(JSON.parse(r2.body).status).toBe('degraded');
  });

  it('GET /ready lists the failed critical checks', async () => {
    const server = await start({
      retries: 0,
      checks: { db: { handler: () => false, critical: true }, cache: () => true },
    });
    const reply = await get(server.port, '/ready');
    expect(reply.status).toBe(503);
    expect(JSON.parse(reply.body)).toEqual({ ready: false, failed: ['db'] });
  });

  it('readiness flips to failing while the server is shutting down', async () => {
    const server = await start({
      checks: {
        slow: async () => {
          await sleep(80);
          return true;
        },
      },
    });
    await sleep(120); // let the startup run finish
    const pending = get(server.port, '/ready');
    await sleep(20);
    const closing = server.close();
    const reply = await pending;
    await closing;
    expect(reply.status).toBe(503);
    expect(JSON.parse(reply.body)).toEqual({ ready: false, reason: 'shutting down' });
  });

  it('matches routes when the URL has a query string', async () => {
    const server = await start({ checks: { ok: () => true } });
    expect((await get(server.port, '/health?verbose=1')).status).toBe(200);
    expect((await get(server.port, '/live?x')).status).toBe(200);
  });

  it('serves endpoints under a basePath without a trailing slash', async () => {
    const server = await start({ basePath: '/api', checks: { ok: () => true } });
    expect((await get(server.port, '/api/health')).status).toBe(200);
    expect((await get(server.port, '/api/ready')).status).toBe(200);
  });

  it('redacts credentials from check errors in the response', async () => {
    const server = await start({
      retries: 0,
      checks: {
        db: () => {
          throw new Error('connect ECONNREFUSED postgres://admin:s3cret@10.0.0.5:5432/app');
        },
      },
    });
    const reply = await get(server.port, '/health');
    expect(reply.body).not.toContain('s3cret');
    expect(reply.body).toContain('postgres://admin:***@10.0.0.5:5432/app');
    expect(reply.body).not.toContain('    at ');
  });

  it('escapes Prometheus label values', async () => {
    const server = await start({ checks: { 'a"} 1\nfake_metric{x="': () => true } });
    await sleep(20);
    const reply = await get(server.port, '/metrics');
    const lines = reply.body.split('\n');
    expect(lines.some((l) => l.startsWith('fake_metric'))).toBe(false);
    expect(reply.body).toContain('health_check_status{name="a\\"} 1\\nfake_metric{x=\\""} 1');
    expect(reply.body).toMatch(/health_check_total\{name="a\\"\} 1\\nfake_metric\{x=\\""\} \d+/);
  });
});

describe('result sharing (thundering herd) and caching', () => {
  it('concurrent requests share one run of the checks', async () => {
    // The check stays pending until the server has received all 20 requests,
    // so the test does not depend on how fast a loaded machine delivers them.
    let calls = 0;
    let gated = false;
    const waiting: Array<() => void> = [];
    const release = (): void => waiting.splice(0).forEach((resolve) => resolve());
    const server = await start({
      checks: {
        slow: async () => {
          calls++;
          if (gated) await new Promise<void>((resolve) => waiting.push(resolve));
          return true;
        },
      },
    });
    await sleep(80);
    calls = 0;
    gated = true;
    let received = 0;
    const emit = http.Server.prototype.emit;
    vi.spyOn(http.Server.prototype, 'emit').mockImplementation(function (
      this: http.Server,
      event: string | symbol,
      ...args: unknown[]
    ) {
      const result = emit.call(this, event, ...args);
      if (event === 'request' && ++received === 20) setImmediate(() => release());
      return result;
    });
    const replies = await Promise.all(
      Array.from({ length: 20 }, () => get(server.port, '/health'))
    );
    expect(replies.every((r) => r.status === 200)).toBe(true);
    expect(calls).toBe(1);
  });

  it('cacheTtl serves fresh results without re-running checks', async () => {
    let calls = 0;
    const server = await start({
      cacheTtl: 150,
      checks: {
        c: () => {
          calls++;
          return true;
        },
      },
    });
    await server.status();
    const after = calls;
    await server.status();
    await server.status();
    expect(calls).toBe(after);
    await sleep(170);
    await server.status();
    expect(calls).toBe(after + 1);
  });

  it('a check registered after start is included in the next status', async () => {
    const server = await start({});
    server.register('dynamic', () => true);
    const status = await server.status();
    expect(status.checks['dynamic']?.status).toBe('healthy');
  });
});

describe('server lifecycle', () => {
  it('honours per-check intervals and interval 0 disables timers', async () => {
    let fast = 0;
    let never = 0;
    const server = await start({
      interval: '1h',
      checks: {
        fast: {
          handler: () => {
            fast++;
            return true;
          },
          interval: 20,
        },
        never: {
          handler: () => {
            never++;
            return true;
          },
          interval: 0,
        },
      },
    });
    await sleep(130);
    expect(fast).toBeGreaterThanOrEqual(3);
    expect(never).toBe(1); // only the startup run
    await server.close();
  });

  it('can start again after a failed listen', async () => {
    const blocker = http.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const port = (blocker.address() as AddressInfo).port;

    const server = createServer({ port, host: '127.0.0.1' });
    await expect(server.start()).rejects.toThrow('Failed to start server');

    await new Promise<void>((r) => blocker.close(() => r()));
    await server.start();
    expect(server.port).toBe(port);
    await server.close();
  });
});

describe('remote checks', () => {
  it('uses the fetch option and clears its timer when the request fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fakeFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const result = await health.checkRemote('http://127.0.0.1:1/health', {
      timeout: 60_000,
      fetch: fakeFetch as unknown as typeof fetch,
    });
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('error');
    expect(result.error).toBe('ECONNREFUSED');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a server that stalls the body', async () => {
    const stall = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"status":');
    });
    await new Promise<void>((r) => stall.listen(0, '127.0.0.1', r));
    const port = (stall.address() as AddressInfo).port;
    try {
      const started = Date.now();
      const result = await health.checkRemote(`http://127.0.0.1:${port}/health`, { timeout: 150 });
      expect(result.status).toBe('error');
      expect(result.error).toBe('Request timed out after 150ms');
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      stall.closeAllConnections();
      await new Promise<void>((r) => stall.close(() => r()));
    }
  });

  it('does not abort at once for a timeout above the timer range (Infinity, 30 days)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Answers after 50 ms unless aborted
    const slowFetch = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(
          () => resolve(new Response('{"status":"healthy"}', { status: 200 })),
          50
        );
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        });
      })) as typeof fetch;
    for (const timeout of [Infinity, 30 * 24 * 3600 * 1000]) {
      const pending = health.checkRemote('http://service/health', { timeout, fetch: slowFetch });
      await vi.advanceTimersByTimeAsync(50);
      expect((await pending).status).toBe('healthy');
    }
    vi.useRealTimers();
  });
});

describe('kernel plugins', () => {
  function kernel(options: Parameters<typeof createHealthKernel>[0]) {
    const k = createHealthKernel(options);
    (k.getContext() as { logger: Logger }).logger = silentLogger;
    return k;
  }

  it('httpPlugin closes its server on kernel.destroy()', async () => {
    const k = kernel({ port: 0, host: '127.0.0.1' });
    k.use(httpPlugin);
    await k.init();
    const server = k.getContext().server as HealthServer;
    expect((await get(server.port, '/live')).status).toBe(200);
    const port = server.port;
    await k.destroy();
    await expect(get(port, '/live')).rejects.toThrow();
  });

  it('httpPluginWithOptions closes its server on kernel.destroy()', async () => {
    const k = kernel({ port: 0 });
    k.use(httpPluginWithOptions({ host: '127.0.0.1' }));
    await k.init();
    const port = (k.getContext().server as HealthServer).port;
    await k.destroy();
    await expect(get(port, '/live')).rejects.toThrow();
  });

  it('runnerPlugin records failing checks as unhealthy and feeds the history plugin', async () => {
    const k = kernel({
      port: 0,
      interval: 20,
      retries: 0,
      checks: {
        db: () => {
          throw new Error('down');
        },
      },
    });
    k.use(runnerPlugin);
    k.use(historyPlugin);
    await k.init();
    await sleep(90);
    const ctx = k.getContext() as HealthContext & {
      history: { getCheckHistory(name: string): unknown[] };
    };
    expect(ctx.results.get('db')).toMatchObject({ status: 'unhealthy' });
    expect(ctx.results.get('db')?.error).toContain('down');
    expect(ctx.history.getCheckHistory('db').length).toBeGreaterThan(0);
    await k.destroy();
  });

  it('destroying one kernel does not stop the runner of another', async () => {
    let runsB = 0;
    const a = kernel({ port: 0, interval: 20, checks: { a: () => true } });
    const b = kernel({
      port: 0,
      interval: 20,
      checks: {
        b: () => {
          runsB++;
          return true;
        },
      },
    });
    a.use(runnerPlugin);
    b.use(runnerPlugin);
    await a.init();
    await b.init();
    await a.destroy();
    const before = runsB;
    await sleep(90);
    expect(runsB).toBeGreaterThan(before);
    await b.destroy();
  });
});

describe('runner plugin details', () => {
  function kernel(options: Parameters<typeof createHealthKernel>[0]) {
    const k = createHealthKernel(options);
    (k.getContext() as { logger: Logger }).logger = silentLogger;
    return k;
  }

  it('interval 0 disables a check, overlapping runs are skipped, config weight/critical are stored', async () => {
    let zero = 0;
    let slowRuns = 0;
    const k = kernel({
      port: 0,
      interval: 10,
      checks: {
        zero: {
          handler: () => {
            zero++;
            return true;
          },
          interval: 0,
        },
        slow: {
          handler: async () => {
            slowRuns++;
            await sleep(60);
            return { status: 'healthy' as const, weight: 1 };
          },
          weight: 70,
          critical: true,
        },
      },
    });
    k.use(runnerPlugin);
    await k.init();
    await sleep(100);
    expect(zero).toBe(0);
    // 10ms ticks for ~100ms, but each run takes 60ms and runs never overlap.
    expect(slowRuns).toBeLessThanOrEqual(2);
    expect(k.getContext().results.get('slow')).toMatchObject({ weight: 70, critical: true });
    await k.destroy();
  });

  it('onDestroy() without a context clears every runner timer (1.0.x behaviour)', async () => {
    let runs = 0;
    const k = kernel({
      port: 0,
      interval: 10,
      checks: {
        c: () => {
          runs++;
          return true;
        },
      },
    });
    k.use(runnerPlugin);
    await k.init();
    await (runnerPlugin.onDestroy as () => void | Promise<void>)();
    await (runnerPlugin.onDestroy as (ctx: object) => void | Promise<void>)({});
    const before = runs;
    await sleep(50);
    expect(runs).toBe(before);
    await k.destroy();
  });
});

describe('readiness without critical checks', () => {
  it('lists every unhealthy check when none is critical', async () => {
    const server = await start({ retries: 0, checks: { a: () => false, b: () => false } });
    const reply = await get(server.port, '/ready');
    expect(reply.status).toBe(503);
    expect(JSON.parse(reply.body)).toEqual({ ready: false, failed: ['a', 'b'] });
  });
});

describe('metrics formatting', () => {
  it('does not emit made-up execution totals', () => {
    const output = formatPrometheusMetrics({
      status: 'healthy',
      score: 100,
      uptime: 1,
      timestamp: new Date().toISOString(),
      checks: { db: { status: 'healthy', latency: 1, lastCheck: new Date().toISOString() } },
    });
    expect(output).not.toContain('health_check_total');
  });
});

describe('utilities', () => {
  it('redactSecrets hides URL passwords and key/value secrets', () => {
    expect(redactSecrets('postgres://app:hunter2@db:5432/x')).toBe('postgres://app:***@db:5432/x');
    expect(redactSecrets('Server=x;Password=Pa55;Database=y')).toBe(
      'Server=x;Password=***;Database=y'
    );
    expect(redactSecrets('redis://:pw@cache:6379')).toBe('redis://:***@cache:6379');
    expect(redactSecrets('http://host:8080/path')).toBe('http://host:8080/path');
  });

  it('redactSecrets stays linear on long input', () => {
    const inputs = ['a'.repeat(200_000), 'a:'.repeat(100_000), `x://${'a'.repeat(200_000)}`];
    for (const input of inputs) {
      const started = Date.now();
      redactSecrets(input);
      expect(Date.now() - started).toBeLessThan(500);
    }
  });

  it('createTimer().reset() restarts the timer', async () => {
    const timer = createTimer();
    await sleep(40);
    expect(timer.reset()).toBeGreaterThanOrEqual(35);
    expect(timer.elapsed()).toBeLessThan(30);
  });
});

describe('version and CLI', () => {
  it('VERSION matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
  });

  it('check command times out against a stalled endpoint (exit code 3)', async () => {
    const stall = http.createServer(() => {
      /* never answers */
    });
    await new Promise<void>((r) => stall.listen(0, '127.0.0.1', r));
    const port = (stall.address() as AddressInfo).port;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = process.exitCode;
    try {
      const started = Date.now();
      await checkCommand(`http://127.0.0.1:${port}/health`, 'minimal', 150);
      expect(Date.now() - started).toBeLessThan(1500);
      expect(process.exitCode).toBe(3);
    } finally {
      process.exitCode = previous;
      stall.closeAllConnections();
      await new Promise<void>((r) => stall.close(() => r()));
    }
    expect(errorSpy).toHaveBeenCalled();
  });

  it('check command rejects a response that is not a health status (exit code 3)', async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(_req.url === '/ready' ? { ready: true } : { status: 'healthy' }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = process.exitCode;
    try {
      await checkCommand(`http://127.0.0.1:${port}/ready`, 'table');
      expect(process.exitCode).toBe(3);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain('Unexpected response');

      process.exitCode = undefined;
      await checkCommand(`http://127.0.0.1:${port}/health`, 'table');
      expect(process.exitCode).toBe(0);
      expect(logSpy).toHaveBeenCalledWith('Status: healthy');
    } finally {
      process.exitCode = previous;
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('`check` without a URL shows the help', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const argv = process.argv;
    try {
      process.argv = ['node', 'health', 'check'];
      await main();
      expect(String(logSpy.mock.calls[0]?.[0])).toContain('USAGE:');
    } finally {
      process.argv = argv;
    }
  });

  it('--quiet prints only the status and unsupported flags warn', async () => {
    const server = await start({ checks: { ok: () => true } });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const argv = process.argv;
    const previous = process.exitCode;
    try {
      process.argv = [
        'node',
        'health',
        'check',
        `http://127.0.0.1:${server.port}/health`,
        '--quiet',
        '--check-db',
      ];
      await main();
      expect(logSpy.mock.calls).toEqual([['healthy']]);
      expect(errorSpy).toHaveBeenCalledWith(
        'Warning: --check-db is not supported and was ignored.'
      );
      expect(process.exitCode).toBe(0);
    } finally {
      process.argv = argv;
      process.exitCode = previous;
    }
  });
});
