import { CodeBlock } from '@/components/code/CodeBlock';
import { cn } from '@/lib/utils';

const healthServe = `import { health } from '@oxog/health';

const server = await health.serve({
  port: 9000,
  host: '0.0.0.0',
  timeout: 5000,
  retries: 2,
  interval: '30s',
  checks: {
    database: async () => {
      await db.ping();
    },
  },
  thresholds: {
    healthy: 80,
    degraded: 50,
  },
});`;

const healthCheck = `import { health } from '@oxog/health';

const result = await health.check({
  checks: {
    database: async () => {
      await db.ping();
    },
    redis: async () => {
      await redis.ping();
    },
  },
  timeout: 5000,  // per check, default 5000
  parallel: true, // default true
});

// Result:
// {
//   healthy: true,
//   score: 100,
//   status: 'healthy',
//   checks: {
//     database: { status: 'healthy', latency: 5, lastCheck: '2026-12-01T11:38:16.606Z' },
//     redis: { status: 'healthy', latency: 2, lastCheck: '2026-12-01T11:38:16.606Z' },
//   },
//   duration: 6
// }`;

const healthCheckRemote = `import { health } from '@oxog/health';

const remote = await health.checkRemote('http://orders:9000/health', { timeout: 3000 });

if (remote.status === 'error') {
  console.error('Unreachable:', remote.error); // e.g. 'Request timed out after 3000ms'
} else {
  // statusCode is 503 when the remote service is unhealthy
  console.log(remote.status, remote.statusCode, remote.data?.score, remote.latency);
}`;

const serverMethods = `// Register a new check
server.register('api', async () => {
  const res = await fetch('https://api.example.com/health');
  return res.ok;
});

// Unregister a check
server.unregister('api'); // true

// List all checks
const checks = server.list(); // ['database']

// Get current status (runs the checks)
const status = await server.status();
console.log(status.status, status.score);

// Close server gracefully
await server.close();`;

interface APIItemProps {
  name: string;
  signature: string;
  description: string;
  params?: Array<{ name: string; type: string; description: string }>;
  returns?: string;
}

function APIItem({ name, signature, description, params, returns }: APIItemProps) {
  return (
    <div className="border-b border-[hsl(var(--border))] pb-8 mb-8 last:border-0">
      <h3 className="text-xl font-semibold mb-2">{name}</h3>
      <code className="block text-sm bg-[hsl(var(--muted))] px-3 py-2 rounded-lg mb-4 font-mono">
        {signature}
      </code>
      <p className="text-[hsl(var(--muted-foreground))] mb-4">{description}</p>

      {params && params.length > 0 && (
        <div className="mb-4">
          <h4 className="font-medium mb-2">Parameters</h4>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[hsl(var(--border))]">
                  <th className="text-left py-2 pr-4">Name</th>
                  <th className="text-left py-2 pr-4">Type</th>
                  <th className="text-left py-2">Description</th>
                </tr>
              </thead>
              <tbody>
                {params.map((param) => (
                  <tr key={param.name} className="border-b border-[hsl(var(--border)/0.5)]">
                    <td className="py-2 pr-4 font-mono text-[hsl(var(--primary))]">
                      {param.name}
                    </td>
                    <td className="py-2 pr-4 font-mono text-[hsl(var(--muted-foreground))]">
                      {param.type}
                    </td>
                    <td className="py-2 text-[hsl(var(--muted-foreground))]">
                      {param.description}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {returns && (
        <div>
          <h4 className="font-medium mb-2">Returns</h4>
          <code className="text-sm text-[hsl(var(--muted-foreground))]">{returns}</code>
        </div>
      )}
    </div>
  );
}

export function API() {
  return (
    <div className="container mx-auto px-4 py-10">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-4xl font-bold mb-4">API Reference</h1>
        <p className="text-lg text-[hsl(var(--muted-foreground))] mb-10">
          Complete API documentation for @oxog/health
        </p>

        {/* Main API */}
        <section className="mb-12">
          <h2 className="text-2xl font-bold mb-6 pb-2 border-b border-[hsl(var(--border))]">
            Main API
          </h2>

          <APIItem
            name="health.serve()"
            signature="health.serve(options: ServeOptions): Promise<HealthServer>"
            description="Start a health check server with the specified options."
            params={[
              { name: 'port', type: 'number', description: 'HTTP port to listen on (required)' },
              { name: 'host', type: 'string', description: "Host to bind to (default: '0.0.0.0')" },
              { name: 'basePath', type: 'string', description: "Prefix for all endpoints (default: '/')" },
              { name: 'timeout', type: 'number', description: 'Timeout per check in ms (default: 5000)' },
              { name: 'retries', type: 'number', description: 'Retries after a failed attempt; timeouts are not retried (default: 2)' },
              { name: 'interval', type: 'string | number', description: "Background re-check interval (default: '30s'; 0 disables)" },
              { name: 'checks', type: 'Record<string, CheckHandler | CheckConfig>', description: 'Health check definitions' },
              { name: 'thresholds', type: 'ThresholdConfig', description: 'Score thresholds (default: { healthy: 80, degraded: 50 })' },
              { name: 'concurrency', type: 'number', description: 'Max checks running at once (default: 0 = unlimited)' },
              { name: 'cacheTtl', type: 'number', description: 'Reuse check results for N ms (default: 0)' },
            ]}
            returns="Promise<HealthServer>"
          />

          <CodeBlock code={healthServe} language="typescript" title="serve-example.ts" />

          <APIItem
            name="health.check()"
            signature="health.check(options: OneShotCheckOptions): Promise<OneShotCheckResult>"
            description="Run checks once without starting a server. Failing, rejecting and timed-out checks are reported as unhealthy; critical and weight are applied."
            params={[
              { name: 'checks', type: 'Record<string, CheckHandler | CheckConfig>', description: 'Health checks to execute' },
              { name: 'timeout', type: 'number', description: 'Timeout per check in ms (default: 5000)' },
              { name: 'parallel', type: 'boolean', description: 'Run checks in parallel (default: true)' },
            ]}
            returns="Promise<{ healthy, score, status, checks, duration }>"
          />

          <CodeBlock code={healthCheck} language="typescript" title="check-example.ts" />

          <APIItem
            name="health.checkRemote()"
            signature="health.checkRemote(url: string, options?: RemoteCheckOptions): Promise<RemoteCheckResult>"
            description="Fetch a remote health endpoint and parse its JSON body (also for 503 responses). Never throws: network errors and timeouts return status 'error'."
            params={[
              { name: 'url', type: 'string', description: 'URL of the remote health endpoint' },
              { name: 'options.timeout', type: 'number', description: 'Request timeout in ms (default: 5000)' },
              { name: 'options.fetch', type: 'typeof fetch', description: 'Custom fetch implementation' },
            ]}
            returns="Promise<{ status, data?, statusCode?, error?, latency? }>"
          />

          <CodeBlock code={healthCheckRemote} language="typescript" title="check-remote.ts" />

          <APIItem
            name="health.create()"
            signature="health.create(options?: ServeOptions): HealthKernel"
            description="Create an empty micro-kernel for composing plugins (see Plugins). Options default to { port: 9000 }."
            returns="HealthKernel"
          />
        </section>

        {/* Server Methods */}
        <section className="mb-12">
          <h2 className="text-2xl font-bold mb-6 pb-2 border-b border-[hsl(var(--border))]">
            Server Methods
          </h2>

          <CodeBlock code={serverMethods} language="typescript" title="server-methods.ts" />

          <div className="space-y-6 mt-6">
            <div className={cn('p-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]')}>
              <h4 className="font-semibold mb-1">server.register(name, check)</h4>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Register a health check (function or CheckConfig); replaces an existing check with the same name.
              </p>
            </div>
            <div className={cn('p-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]')}>
              <h4 className="font-semibold mb-1">server.unregister(name)</h4>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Remove a health check by name (and its interval timer). Returns true if found and removed.
              </p>
            </div>
            <div className={cn('p-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]')}>
              <h4 className="font-semibold mb-1">server.list()</h4>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Get an array of all registered check names.
              </p>
            </div>
            <div className={cn('p-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]')}>
              <h4 className="font-semibold mb-1">server.status()</h4>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Run the checks and return the aggregated HealthStatus (status, score, uptime, timestamp, checks).
              </p>
            </div>
            <div className={cn('p-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]')}>
              <h4 className="font-semibold mb-1">server.close()</h4>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Stop the interval checks, answer /ready with 503 while closing, close idle
                keep-alive connections and stop the server.
              </p>
            </div>
            <div className={cn('p-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]')}>
              <h4 className="font-semibold mb-1">server.start()</h4>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Start listening (health.serve() already calls it). Can be retried after a failed
                listen, e.g. EADDRINUSE.
              </p>
            </div>
            <div className={cn('p-4 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]')}>
              <h4 className="font-semibold mb-1">server.port / server.host / server.startTime</h4>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                Read-only properties of the running server.
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
