/**
 * @oxog/health - Kernel Event Handlers Coverage Tests
 */

import { describe, it, expect, vi } from 'vitest';
import { createHealthKernel } from '../../src/kernel.js';

describe('Kernel EventBus Multiple Handlers', () => {
  it('should add multiple handlers to same event', () => {
    const kernel = createHealthKernel({ port: 0 });

    const handler1 = vi.fn();
    const handler2 = vi.fn();
    const handler3 = vi.fn();

    // Add first handler (creates the Set)
    kernel.on('test:multi', handler1);
    // Add second handler (adds to existing Set - covers line 63-64)
    kernel.on('test:multi', handler2);
    // Add third handler
    kernel.on('test:multi', handler3);

    kernel.emit('test:multi', { value: 42 });

    expect(handler1).toHaveBeenCalledWith({ value: 42 });
    expect(handler2).toHaveBeenCalledWith({ value: 42 });
    expect(handler3).toHaveBeenCalledWith({ value: 42 });

    void kernel.destroy();
  });

  it('should handle once() then regular on() for same event', () => {
    const kernel = createHealthKernel({ port: 0 });
    const context = kernel.getContext();

    const onceHandler = vi.fn();
    const regularHandler = vi.fn();

    // Add once handler first
    context.events.once('mixed:event', onceHandler);
    // Add regular handler (adds to existing Set)
    kernel.on('mixed:event', regularHandler);

    // First emit
    kernel.emit('mixed:event', { n: 1 });
    expect(onceHandler).toHaveBeenCalledTimes(1);
    expect(regularHandler).toHaveBeenCalledTimes(1);

    // Second emit - once handler should not be called
    kernel.emit('mixed:event', { n: 2 });
    expect(onceHandler).toHaveBeenCalledTimes(1);
    expect(regularHandler).toHaveBeenCalledTimes(2);

    void kernel.destroy();
  });
});

describe('Kernel EventBus error handling', () => {
  it('logs a rejecting async handler instead of leaving an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const probe = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', probe);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const kernel = createHealthKernel({ port: 0 });
      const failure = new Error('listener failed');
      kernel.on('check:completed', async () => {
        throw failure;
      });
      kernel.getContext().events.once('check:completed', async () => {
        throw failure;
      });

      kernel.emit('check:completed', { name: 'db' });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy).toHaveBeenCalledWith("Error in event handler for 'check:completed':", failure);
      expect(unhandled).toEqual([]);
      await kernel.destroy();
    } finally {
      spy.mockRestore();
      process.off('unhandledRejection', probe);
    }
  });

  it('runs a once() handler a single time even when it throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const kernel = createHealthKernel({ port: 0 });
      const handler = vi.fn(() => {
        throw new Error('once failed');
      });
      kernel.getContext().events.once('evt', handler);

      kernel.emit('evt', 1);
      kernel.emit('evt', 2);

      expect(handler).toHaveBeenCalledTimes(1);
      await kernel.destroy();
    } finally {
      spy.mockRestore();
    }
  });
});
