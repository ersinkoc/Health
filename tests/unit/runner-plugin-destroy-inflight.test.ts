/**
 * @oxog/health - Runner plugin: interval checks in flight during destroy()
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHealthKernel } from '../../src/kernel.js';
import { runnerPlugin } from '../../src/plugins/core/runner.js';

afterEach(() => {
  vi.useRealTimers();
});

function deferred(): {
  promise: Promise<boolean>;
  resolve: (value: boolean) => void;
  reject: (error: Error) => void;
} {
  let resolve!: (value: boolean) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<boolean>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function startKernelWithInflightCheck(): Promise<{
  kernel: ReturnType<typeof createHealthKernel>;
  gate: ReturnType<typeof deferred>;
  events: string[];
}> {
  vi.useFakeTimers();
  const gate = deferred();
  const kernel = createHealthKernel({
    port: 0,
    interval: '1s',
    retries: 0,
    checks: { db: { handler: () => gate.promise, timeout: 60_000 } },
  });
  kernel.use(runnerPlugin);
  await kernel.init();
  const events: string[] = [];
  kernel.on('check:completed', (data) => events.push((data as { name: string }).name));
  // The interval fires and the check is now in flight.
  await vi.advanceTimersByTimeAsync(1000);
  return { kernel, gate, events };
}

describe('runner plugin interval checks settling after destroy()', () => {
  it('records the result of a run that settles before destroy()', async () => {
    const { kernel, gate, events } = await startKernelWithInflightCheck();
    gate.resolve(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(kernel.getContext().results.get('db')?.status).toBe('healthy');
    expect(events).toEqual(['db']);
    await kernel.destroy();
  });

  it('drops a successful run that settles after destroy()', async () => {
    const { kernel, gate, events } = await startKernelWithInflightCheck();
    await kernel.destroy();
    gate.resolve(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(kernel.getContext().results.has('db')).toBe(false);
    expect(events).toEqual([]);
  });

  it('drops a failed run that settles after destroy()', async () => {
    const { kernel, gate, events } = await startKernelWithInflightCheck();
    await kernel.destroy();
    gate.reject(new Error('connection refused'));
    await vi.advanceTimersByTimeAsync(0);

    expect(kernel.getContext().results.has('db')).toBe(false);
    expect(events).toEqual([]);
  });
});
