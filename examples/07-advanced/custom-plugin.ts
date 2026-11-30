/**
 * @oxog/health - Custom Plugin Example
 *
 * Create custom plugins to extend functionality.
 */

import { health, httpPlugin, runnerPlugin, historyPlugin } from '@oxog/health';
import type { Plugin, HealthContext, CheckResult } from '@oxog/health';

// Custom notification plugin: the runner plugin emits `check:completed`
// after every interval run of a check.
const notificationPlugin: Plugin<HealthContext> = {
  name: 'notification',
  version: '1.0.0',
  dependencies: ['runner'],

  install(kernel) {
    kernel.on('check:completed', (data) => {
      const { name, result } = data as { name: string; result: CheckResult };
      if (result.status === 'unhealthy') {
        console.log(`ALERT: check '${name}' is unhealthy: ${result.error ?? 'no details'}`);
        // In real usage, send to Slack, PagerDuty, etc.
      }
    });
  },

  // Plugins receive the kernel context when the kernel is destroyed.
  onDestroy(context) {
    context.logger.info('notification plugin stopped');
  },
};

async function main() {
  // Create kernel with custom plugins
  const kernel = health.create({
    port: 9000,
    interval: '10s',
    checks: {
      database: async () => ({ status: 'healthy' }),
    },
  });
  kernel.use(httpPlugin);
  kernel.use(runnerPlugin);
  kernel.use(historyPlugin);
  kernel.use(notificationPlugin);

  await kernel.init();

  console.log('Custom plugin server running on port 9000');

  process.on('SIGINT', async () => {
    await kernel.destroy();
    process.exit(0);
  });
}

main().catch(console.error);
