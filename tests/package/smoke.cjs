// Runs against the installed package (scripts/check-package.mjs).
const assert = require('node:assert/strict');
const { health, VERSION, httpPlugin } = require('@oxog/health');
const plugins = require('@oxog/health/plugins');

assert.equal(VERSION, require('@oxog/health/package.json').version);
assert.equal(plugins.httpPlugin, httpPlugin);

(async () => {
  const server = await health.serve({
    port: 0,
    host: '127.0.0.1',
    checks: {
      db: { handler: async () => ({ status: 'healthy' }), critical: true, weight: 60 },
      cache: { handler: async () => false, critical: false, weight: 40, retries: 0 },
    },
    thresholds: { healthy: 80, degraded: 50 },
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/health?probe=1`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'degraded');
    assert.equal(body.score, 60);
  } finally {
    await server.close();
  }
  console.log('CJS smoke ok');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
