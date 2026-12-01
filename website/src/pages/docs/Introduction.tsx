import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { CodeBlock } from '@/components/code/CodeBlock';
import { InstallTabs } from '@/components/common/InstallTabs';

const basicUsage = `import { health } from '@oxog/health';

// Start health server
const server = await health.serve({
  port: 9000,
  host: '0.0.0.0',
  checks: {
    database: async () => {
      await db.ping();
    },
  },
});

// Server exposes:
// GET /health  - Full health status (503 when unhealthy)
// GET /ready   - Kubernetes readiness probe
// GET /live    - Kubernetes liveness probe
// GET /metrics - Prometheus text (or JSON with Accept: application/json)
// GET /status  - Alias of /health

await server.close(); // Graceful shutdown`;

const commonJs = `// CommonJS works too
const { health } = require('@oxog/health');`;

const checkKinds = `import { health } from '@oxog/health';

const server = await health.serve({
  port: 9000,
  checks: {
    // 1. Resolve or return true -> healthy; throw, reject or return false -> unhealthy
    database: async () => {
      await db.ping();
    },
    payments: async () => (await fetch('https://payments.internal/ping')).ok,

    // 2. Return a CheckResult for 'degraded', metadata or a custom error
    queue: async () => {
      const lag = await queue.lag();
      return {
        status: lag > 1000 ? 'degraded' : 'healthy',
        metadata: { lag },
      };
    },

    // 3. Use a CheckConfig for per-check options
    cache: {
      handler: async () => {
        await cache.ping();
      },
      timeout: 2000,   // ms, default: server timeout (5000)
      retries: 1,      // default: server retries (2)
      critical: false, // a failing critical check makes the service unhealthy
      weight: 20,      // share of the health score
      interval: '10s', // background re-check interval (0 disables it)
    },
  },
});

// Add or remove checks at runtime
server.register('search', async () => {
  await search.ping();
});
server.unregister('search');`;

const healthResponse = `{
  "status": "unhealthy",
  "score": 50,
  "uptime": 12.48,
  "timestamp": "2026-12-01T11:38:16.544Z",
  "checks": {
    "database": {
      "status": "unhealthy",
      "latency": 0,
      "lastCheck": "2026-12-01T11:38:16.544Z",
      "error": "Check 'database' failed: connect ECONNREFUSED postgres://app:***@db:5432/app"
    },
    "cache": {
      "status": "healthy",
      "latency": 6,
      "lastCheck": "2026-12-01T11:38:16.544Z"
    }
  }
}`;

const probeConfig = `livenessProbe:
  httpGet:
    path: /live
    port: 9000
  periodSeconds: 10
readinessProbe:
  httpGet:
    path: /ready
    port: 9000
  periodSeconds: 5`;

const scoring = `import { health } from '@oxog/health';

await health.serve({
  port: 9000,
  checks: {
    database: { handler: async () => { await db.ping(); }, critical: true, weight: 60 },
    cache: { handler: async () => { await cache.ping(); }, weight: 40 },
  },
  thresholds: {
    healthy: 80,  // score >= 80 -> healthy
    degraded: 50, // score >= 50 -> degraded, below -> unhealthy
  },
});

// cache fails    -> score 60 -> degraded  (/health 200, /ready 200)
// database fails -> critical  -> unhealthy (/health 503, /ready 503)`;

const pluginUsage = `import { health, httpPlugin, runnerPlugin, aggregatorPlugin, metricsPlugin } from '@oxog/health';

const kernel = health.create({
  port: 9000,
  checks: {
    database: async () => {
      await db.ping();
    },
  },
});

kernel.use(httpPlugin).use(runnerPlugin).use(aggregatorPlugin).use(metricsPlugin);

await kernel.init();    // starts the HTTP server and the interval checks
// ...
await kernel.destroy(); // stops timers and closes the server`;

const cliUsage = `# Start a health server (no checks configured: always healthy)
npx @oxog/health serve --port 9000

# Check a remote endpoint (exit code: 0 healthy, 1 degraded, 2 unhealthy, 3 error)
npx @oxog/health check http://localhost:9000/health
npx @oxog/health check http://localhost:9000/health --format json
npx @oxog/health check http://localhost:9000/health --quiet

npx @oxog/health --help
npx @oxog/health --version`;

const configuration = `import { health } from '@oxog/health';

await health.serve({
  port: 9000,          // required
  host: '0.0.0.0',     // default '0.0.0.0'
  basePath: '/',       // e.g. '/internal' -> /internal/health
  timeout: 5000,       // per check, ms
  retries: 2,          // retries after a failed (not timed-out) attempt
  interval: '30s',     // background re-check interval ('500ms', '30s', '5m', '1h' or ms)
  concurrency: 0,      // max checks running at once (0 = unlimited)
  cacheTtl: 0,         // reuse results for N ms (0 = run checks on every request)
  thresholds: { healthy: 80, degraded: 50 },
  checks: {},
});`;

const sections = [
  'installation',
  'quick-start',
  'health-checks',
  'probes',
  'scoring',
  'plugins',
  'cli',
  'configuration',
];

export function Introduction() {
  const location = useLocation();

  // The sidebar routes (/docs/<section>) all render this page; scroll to the section
  useEffect(() => {
    const section = location.pathname.split('/').pop() ?? '';
    if (sections.includes(section)) {
      document.getElementById(section)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      window.scrollTo({ top: 0 });
    }
  }, [location.pathname]);

  return (
    <div className="prose prose-slate dark:prose-invert max-w-none">
      <h1>Introduction</h1>

      <p className="lead">
        <code>@oxog/health</code> is a zero-dependency health check server for
        Node.js applications. It provides HTTP health endpoints, Kubernetes-compatible
        probes, customizable dependency checks, and Prometheus metrics.
      </p>

      <h2 id="installation">Installation</h2>
      <InstallTabs />
      <p>
        The package ships ESM and CommonJS builds and a <code>health</code> CLI.
        It requires Node.js 18 or higher.
      </p>
      <CodeBlock code={commonJs} language="javascript" title="server.cjs" />

      <h2 id="quick-start">Quick Start</h2>
      <p>
        The simplest way to get started is to use the <code>health.serve()</code>
        function to create a health server:
      </p>

      <CodeBlock code={basicUsage} language="typescript" title="server.ts" />

      <h2 id="health-checks">Health Checks</h2>
      <p>
        A check is a function (or a <code>CheckConfig</code> with a <code>handler</code>).
        Checks run when a status endpoint is requested (concurrent requests share one run)
        and in the background every <code>interval</code>. A check that throws, rejects or
        exceeds its <code>timeout</code> is reported as <code>unhealthy</code> with its
        error message; credentials in URLs and <code>password=</code>/<code>token=</code>
        style values are replaced with <code>***</code>.
      </p>
      <CodeBlock code={checkKinds} language="typescript" title="checks.ts" />
      <CodeBlock code={healthResponse} language="json" title="GET /health -> 503 Service Unavailable" />

      <h2 id="probes">Kubernetes Probes</h2>
      <ul>
        <li>
          <code>/live</code> answers <code>200 {'{"alive": true, "uptime": ...}'}</code> as
          long as the process can respond. It does not run checks.
        </li>
        <li>
          <code>/ready</code> answers <code>200 {'{"ready": true}'}</code>, or{' '}
          <code>503 {'{"ready": false, "failed": [...]}'}</code> when the service is
          unhealthy (<code>failed</code> lists the failing critical checks, or all failing
          checks if none is critical). During <code>server.close()</code> it answers 503.
        </li>
        <li>
          <code>/health</code> and <code>/status</code> answer 200 for <code>healthy</code>{' '}
          and <code>degraded</code>, and <code>503</code> for <code>unhealthy</code>.
        </li>
      </ul>
      <CodeBlock code={probeConfig} language="yaml" title="deployment.yaml" />

      <h2 id="scoring">Health Scoring</h2>
      <p>
        Each check scores 100 (healthy), 50 (degraded) or 0 (unhealthy). The overall score
        is the weighted average (checks without <code>weight</code> share equally). A
        failing <code>critical</code> check makes the service unhealthy regardless of the
        score; otherwise the thresholds decide.
      </p>
      <CodeBlock code={scoring} language="typescript" title="scoring.ts" />

      <h2 id="plugins">Plugin System</h2>
      <p>
        <code>health.serve()</code> starts the built-in server directly.{' '}
        <code>health.create()</code> returns an empty micro-kernel that you compose from
        plugins (see the <a href="/plugins">Plugins</a> page):
      </p>
      <CodeBlock code={pluginUsage} language="typescript" title="kernel.ts" />

      <h2 id="cli">CLI Usage</h2>
      <CodeBlock code={cliUsage} language="bash" title="terminal" />

      <h2 id="configuration">Configuration</h2>
      <CodeBlock code={configuration} language="typescript" title="config.ts" />

      <h2>Requirements</h2>
      <ul>
        <li>Node.js 18 or higher</li>
        <li>No runtime dependencies</li>
      </ul>
    </div>
  );
}
