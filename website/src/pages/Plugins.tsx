import { CodeBlock } from '@/components/code/CodeBlock';
import { cn } from '@/lib/utils';
import { Check, Puzzle } from 'lucide-react';

const corePlugins = [
  {
    name: 'http',
    description: 'Zero-dependency HTTP server for health endpoints',
    auto: true,
  },
  {
    name: 'runner',
    description: 'Check execution engine with timeout, retry, and parallel execution',
    auto: true,
  },
  {
    name: 'aggregator',
    description: 'Status aggregation, health scoring, and degradation logic',
    auto: true,
  },
];

const optionalPlugins = [
  {
    name: 'metrics',
    description: 'Prometheus + JSON metrics at /metrics endpoint',
    usage: "kernel.use(metricsPlugin)",
  },
  {
    name: 'cli',
    description: 'CLI commands (serve, check) with argument parsing; also available as the health bin',
    usage: "kernel.use(cliPlugin)",
  },
  {
    name: 'thresholds',
    description: 'Read and change the healthy/degraded score thresholds at runtime (context.thresholds)',
    usage: "kernel.use(thresholdsPlugin)",
  },
  {
    name: 'history',
    description: 'Keeps recent check results per check, with trend analysis (context.history)',
    usage: "kernel.use(historyPlugin)",
  },
];

const customPluginExample = `import {
  health,
  httpPlugin,
  runnerPlugin,
  aggregatorPlugin,
  metricsPlugin,
} from '@oxog/health';
import type { Plugin, HealthContext, CheckResult } from '@oxog/health';

// Define a custom plugin
const loggingPlugin: Plugin<HealthContext> = {
  name: 'logging',
  version: '1.0.0',
  dependencies: ['runner'], // initialized after the runner plugin

  install(kernel) {
    // The runner emits 'check:completed' after every (interval) check run
    kernel.on('check:completed', (data) => {
      const { name, result } = data as { name: string; result: CheckResult; duration: number };
      console.log(\`[LOG] \${name}: \${result.status}\`);
    });
  },

  onInit(context) {
    console.log(\`[LOG] watching \${context.checks.size} check(s)\`);
  },

  onDestroy() {
    console.log('[LOG] Logging plugin destroyed');
  },

  onError(error) {
    console.error('[LOG] Plugin error:', error);
  },
};

// health.create() returns an empty kernel: add the plugins you need
const kernel = health.create({
  port: 9000,
  interval: '10s',
  checks: {
    database: async () => {
      await db.ping();
    },
  },
});

kernel
  .use(httpPlugin)       // HTTP server with /health, /ready, /live, /metrics
  .use(runnerPlugin)     // interval checks, emits check:completed
  .use(aggregatorPlugin) // scoring
  .use(metricsPlugin)
  .use(loggingPlugin);

await kernel.init();
console.log(kernel.listPlugins()); // ['http', 'runner', 'aggregator', 'metrics', 'logging']

// Later: stop timers and close the server
await kernel.destroy();`;

export function Plugins() {
  return (
    <div className="container mx-auto px-4 py-10">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-4xl font-bold mb-4">Plugins</h1>
        <p className="text-lg text-[hsl(var(--muted-foreground))] mb-10">
          Extend functionality with the micro-kernel plugin system
        </p>

        {/* Architecture */}
        <section className="mb-12">
          <h2 className="text-2xl font-bold mb-6 pb-2 border-b border-[hsl(var(--border))]">
            Architecture
          </h2>
          <div className={cn(
            'p-6 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]',
            'font-mono text-sm overflow-x-auto'
          )}>
            <pre className="text-[hsl(var(--muted-foreground))]">{`┌─────────────────────────────────────────────────┐
│                  User Code                       │
├─────────────────────────────────────────────────┤
│            Health Check Registry                 │
│  serve() · check() · register() · unregister()  │
├──────────┬──────────┬───────────┬───────────────┤
│   http   │  runner  │aggregator │   metrics     │
│  plugin  │  plugin  │  plugin   │   plugin      │
├──────────┴──────────┴───────────┴───────────────┤
│               Micro Kernel                       │
│    Check Registry · Event Bus · Error Handler   │
└─────────────────────────────────────────────────┘`}</pre>
          </div>
        </section>

        {/* Core Plugins */}
        <section className="mb-12">
          <h2 className="text-2xl font-bold mb-6 pb-2 border-b border-[hsl(var(--border))]">
            Core Plugins
          </h2>
          <p className="text-[hsl(var(--muted-foreground))] mb-6">
            <code>health.serve()</code> provides this functionality out of the box. When you
            build your own kernel with <code>health.create()</code>, add them with{' '}
            <code>kernel.use()</code>
          </p>

          <div className="space-y-4">
            {corePlugins.map((plugin) => (
              <div
                key={plugin.name}
                className={cn(
                  'flex items-start gap-4 p-4 rounded-xl',
                  'border border-[hsl(var(--border))] bg-[hsl(var(--card))]'
                )}
              >
                <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-[hsl(var(--primary)/0.1)]">
                  <Check className="w-5 h-5 text-[hsl(var(--primary))]" />
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="font-semibold">{plugin.name}</h3>
                    <span className="px-2 py-0.5 rounded text-xs bg-[hsl(var(--primary)/0.1)] text-[hsl(var(--primary))]">
                      Core
                    </span>
                  </div>
                  <p className="text-sm text-[hsl(var(--muted-foreground))]">
                    {plugin.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Optional Plugins */}
        <section className="mb-12">
          <h2 className="text-2xl font-bold mb-6 pb-2 border-b border-[hsl(var(--border))]">
            Optional Plugins
          </h2>
          <p className="text-[hsl(var(--muted-foreground))] mb-6">
            Enable these plugins as needed for additional functionality
          </p>

          <div className="space-y-4">
            {optionalPlugins.map((plugin) => (
              <div
                key={plugin.name}
                className={cn(
                  'flex items-start gap-4 p-4 rounded-xl',
                  'border border-[hsl(var(--border))] bg-[hsl(var(--card))]'
                )}
              >
                <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-[hsl(var(--muted))]">
                  <Puzzle className="w-5 h-5 text-[hsl(var(--muted-foreground))]" />
                </div>
                <div className="flex-1">
                  <h3 className="font-semibold mb-1">{plugin.name}</h3>
                  <p className="text-sm text-[hsl(var(--muted-foreground))] mb-2">
                    {plugin.description}
                  </p>
                  <code className="text-xs bg-[hsl(var(--muted))] px-2 py-1 rounded">
                    {plugin.usage}
                  </code>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Custom Plugins */}
        <section className="mb-12">
          <h2 className="text-2xl font-bold mb-6 pb-2 border-b border-[hsl(var(--border))]">
            Creating Custom Plugins
          </h2>
          <p className="text-[hsl(var(--muted-foreground))] mb-6">
            Create your own plugins to extend the health check system
          </p>

          <CodeBlock
            code={customPluginExample}
            language="typescript"
            title="custom-plugin.ts"
          />
        </section>
      </div>
    </div>
  );
}
