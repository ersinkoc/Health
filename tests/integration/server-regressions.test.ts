/**
 * @oxog/health - Regression tests for HTTP method handling, server lifecycle
 * and check scheduling defects fixed after 1.2.0.
 *
 * Servers bind to 127.0.0.1 on an ephemeral port.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import http from 'node:http';
import { serve, createServer, createCheckRunner, health } from '../../src/index.js';
import { createHealthKernel } from '../../src/kernel.js';
import { runnerPlugin } from '../../src/plugins/core/runner.js';
import { ServerError } from '../../src/errors.js';
import type { HealthServer, ServeOptions } from '../../src/types.js';

interface Reply {
  status: number;
  body: string;
  type: string | undefined;
  allow?: string | undefined;
}

function request(port: number, method: string, path: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          body,
          type: res.headers['content-type'],
          allow: res.headers['allow'],
        })
      );
    });
    req.on('error', reject);
    req.end();
  });
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const servers: HealthServer[] = [];
async function start(options: Omit<ServeOptions, 'port'>): Promise<HealthServer> {
  const server = await serve({ host: '127.0.0.1', interval: 0, ...options, port: 0 });
  servers.push(server);
  return server;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe('HEAD requests', () => {
  it('answer like GET without a body on every endpoint', async () => {
    const ok = await start({ checks: { ok: () => true } });
    for (const path of ['/health', '/ready', '/live', '/metrics', '/status']) {
      const get = await request(ok.port, 'GET', path);
      const head = await request(ok.port, 'HEAD', path);
      expect(head.status).toBe(get.status);
      expect(head.type).toBe(get.type);
      expect(head.body).toBe('');
    }
    expect((await request(ok.port, 'HEAD', '/missing')).status).toBe(404);
  });

  it('report 503 when unhealthy', async () => {
    const bad = await start({ checks: { db: { handler: () => false, critical: true } } });
    expect((await request(bad.port, 'HEAD', '/health')).status).toBe(503);
    expect((await request(bad.port, 'HEAD', '/ready')).status).toBe(503);
  });
});

describe('close() while start() is pending', () => {
  it('rejects start() and leaves no listener or timer behind', async () => {
    const server = createServer({ host: '127.0.0.1', port: 0, checks: { a: () => true } });
    const internals = server as unknown as {
      server: http.Server | null;
      checkIntervals: Map<string, unknown>;
    };
    const starting = server.start();
    const raw = internals.server as http.Server;
    const closing = server.close();
    await expect(starting).rejects.toBeInstanceOf(ServerError);
    await closing;
    expect(raw.listening).toBe(false);
    expect(internals.server).toBeNull();
    expect(internals.checkIntervals.size).toBe(0);

    // The instance can still be started afterwards.
    await server.start();
    servers.push(server);
    expect((await request(server.port, 'GET', '/live')).status).toBe(200);
  });
});

describe('re-registering a check while its previous run is in flight', () => {
  it('runs and reports the new check instead of waiting on the old run', async () => {
    const gate = deferred();
    const server = createServer({
      host: '127.0.0.1',
      port: 0,
      checks: {
        db: async () => {
          await gate.promise;
          return true;
        },
      },
    });
    const first = server.status();
    server.register('db', { handler: () => false, critical: true });
    const second = await server.status();
    expect(second.status).toBe('unhealthy');
    expect(second.checks['db']?.status).toBe('unhealthy');

    gate.resolve();
    await first;
    // The late result of the replaced check is discarded.
    expect((await server.status()).checks['db']?.status).toBe('unhealthy');
  });
});

describe('check timeouts above the timer limit', () => {
  it('do not fire immediately', async () => {
    const runner = createCheckRunner({ retries: 0 });
    for (const timeout of [2 ** 31, Infinity]) {
      const gate = deferred<boolean>();
      const run = runner.runSafe('slow', { handler: () => gate.promise, timeout });
      // An overflowing timer fires after 1ms.
      await new Promise((resolve) => setTimeout(resolve, 20));
      gate.resolve(true);
      expect((await run).result.status).toBe('healthy');
    }
  });
});

describe('unsupported methods', () => {
  it('answer 405 with an Allow header on known endpoints and 404 elsewhere', async () => {
    const server = await start({ checks: { ok: () => true } });
    for (const method of ['POST', 'PUT', 'DELETE']) {
      for (const path of ['/health', '/ready', '/live', '/metrics', '/status']) {
        const reply = await request(server.port, method, path);
        expect(reply.status).toBe(405);
        expect(reply.allow).toBe('GET, HEAD');
        expect(JSON.parse(reply.body)).toEqual({ error: 'Method Not Allowed', status: 405 });
      }
    }
    expect((await request(server.port, 'POST', '/missing')).status).toBe(404);
    expect((await request(server.port, 'OPTIONS', '/health')).status).toBe(204);
  });
});

describe('checks named like Object.prototype members', () => {
  function protoChecks(): Record<string, () => boolean> {
    const checks: Record<string, () => boolean> = { constructor: () => true };
    Object.defineProperty(checks, '__proto__', {
      value: () => false,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return checks;
  }

  it('appear in the status output', async () => {
    const server = await start({ retries: 0, checks: protoChecks() });
    const reply = await request(server.port, 'GET', '/health');
    const body = JSON.parse(reply.body) as { checks: Record<string, unknown> };
    expect(Object.keys(body.checks).sort()).toEqual(['__proto__', 'constructor']);
    expect(Object.getOwnPropertyDescriptor(body.checks, '__proto__')?.value).toMatchObject({
      status: 'unhealthy',
    });

    const oneShot = await health.check({ checks: protoChecks() });
    expect(Object.keys(oneShot.checks).sort()).toEqual(['__proto__', 'constructor']);
  });

  it('get their own runner metrics', async () => {
    vi.useFakeTimers();
    try {
      const kernel = createHealthKernel({
        port: 0,
        interval: 10,
        retries: 0,
        checks: { constructor: () => true },
      });
      (kernel.getContext() as unknown as { logger: unknown }).logger = {
        info() {},
        warn() {},
        error() {},
        debug() {},
      };
      kernel.use(runnerPlugin);
      await kernel.init();
      await vi.advanceTimersByTimeAsync(15);
      expect(
        Object.getOwnPropertyDescriptor(kernel.getContext().metrics.checks, 'constructor')?.value
      ).toMatchObject({ success: 1, failure: 0 });
      await kernel.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('basePath', () => {
  it('serves only the prefixed paths; unprefixed paths answer 404', async () => {
    const server = await start({ basePath: '/api', checks: { ok: () => true } });
    for (const endpoint of ['health', 'ready', 'live', 'metrics', 'status']) {
      expect((await request(server.port, 'GET', `/api/${endpoint}`)).status).toBe(200);
      expect((await request(server.port, 'GET', `/${endpoint}`)).status).toBe(404);
      expect((await request(server.port, 'HEAD', `/${endpoint}`)).status).toBe(404);
      expect((await request(server.port, 'POST', `/${endpoint}`)).status).toBe(404);
      expect((await request(server.port, 'POST', `/api/${endpoint}`)).status).toBe(405);
    }
  });
});

describe('check registered while start() is pending', () => {
  it('leaves no interval timer behind after close()', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const server = createServer({ port: 0, host: '127.0.0.1', interval: '1m' });
      const started = server.start();
      server.register('late', () => true);
      await started;
      expect(vi.getTimerCount()).toBe(1);
      await server.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
