import { CodeBlock } from '@/components/code/CodeBlock';

const basicExample = `import { health } from '@oxog/health';

const server = await health.serve({
  port: 9000,
  checks: {
    // Resolving (or returning true) = healthy, throwing or returning false = unhealthy
    database: async () => {
      await db.ping();
    },
    // Return a CheckResult to report 'degraded' or attach metadata
    queue: async () => {
      const lag = await queue.lag();
      return { status: lag > 1000 ? 'degraded' : 'healthy', metadata: { lag } };
    },
  },
});

console.log(\`Health server running on port \${server.port}\`);
// GET /health -> 200 (healthy / degraded) or 503 (unhealthy)`;

export function QuickStart() {
  return (
    <section className="py-20">
      <div className="container mx-auto px-4">
        <div className="text-center mb-12">
          <h2 className="text-3xl md:text-4xl font-bold mb-4">Quick Start</h2>
          <p className="text-lg text-[hsl(var(--muted-foreground))] max-w-2xl mx-auto">
            Get up and running in seconds with a simple API
          </p>
        </div>

        <div className="max-w-3xl mx-auto">
          <CodeBlock
            code={basicExample}
            language="typescript"
            title="server.ts"
          />
        </div>
      </div>
    </section>
  );
}
