// Runs against the installed package (scripts/check-package.mjs).
import assert from 'node:assert/strict';
import health, { health as named, VERSION, httpPlugin, createAggregator } from '@oxog/health';
import * as plugins from '@oxog/health/plugins';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
assert.equal(VERSION, require('@oxog/health/package.json').version);
assert.equal(health, named);

// Entry points share one copy of the code.
assert.equal(plugins.httpPlugin, httpPlugin);

// README "Quick Start" with stand-in clients.
const db = { ping: async () => {} };
const redis = { ping: async () => 'PONG' };
const server = await health.serve({
  port: 0,
  host: '127.0.0.1',
  checks: {
    database: async () => {
      await db.ping();
      return { status: 'healthy', latency: 5 };
    },
    redis: async () => {
      await redis.ping();
      return { status: 'healthy', latency: 2 };
    },
    // llms.txt style: resolve with whatever the client returns
    cache: () => redis.ping(),
  },
});
try {
  const base = `http://127.0.0.1:${server.port}`;
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'healthy');
  assert.deepEqual(Object.keys(body.checks).sort(), ['cache', 'database', 'redis']);
  assert.equal((await fetch(`${base}/ready`)).status, 200);
  assert.equal((await fetch(`${base}/live`)).status, 200);
  const metrics = await (await fetch(`${base}/metrics`)).text();
  assert.match(metrics, /health_check_status\{name="database"\} 1/);

  server.register('db2', {
    handler: () => {
      throw new Error('postgres://u:pw@h/db down');
    },
    critical: true,
    retries: 0,
  });
  const down = await fetch(`${base}/health`);
  assert.equal(down.status, 503);
  const text = await down.text();
  assert.ok(!text.includes(':pw@'), 'credentials must be redacted');
  assert.equal((await fetch(`${base}/ready`)).status, 503);

  const remote = await health.checkRemote(`${base}/health`);
  assert.equal(remote.status, 'unhealthy');
  assert.equal(remote.statusCode, 503);
} finally {
  await server.close();
}

// One-shot check reports failures.
const result = await health.check({
  checks: { ok: () => true, bad: () => Promise.reject(new Error('x')) },
});
assert.equal(result.checks.bad.status, 'unhealthy');
assert.equal(createAggregator().predictStatus(90), 'healthy');
console.log('ESM smoke ok');
