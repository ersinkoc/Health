/**
 * @oxog/health - a plugin's onError receives its own init/destroy failures
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHealthKernel } from '../../src/kernel.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Kernel plugin onError', () => {
  it('receives a failing onInit and onDestroy', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const seen: string[] = [];
    const kernel = createHealthKernel({ port: 0 });
    kernel.use({
      name: 'p',
      version: '1.0.0',
      install() {},
      onError: (error) => void seen.push(error.message),
      onInit() {
        throw new Error('init failed');
      },
      onDestroy() {
        throw new Error('destroy failed');
      },
    });

    await expect(kernel.init()).rejects.toThrow("Plugin 'p' error: init failed");
    await kernel.destroy();

    expect(seen).toEqual(['init failed', 'destroy failed']);
  });

  it('logs a throwing onError instead of replacing the error or stopping destroy()', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const destroyed = vi.fn();
    const kernel = createHealthKernel({ port: 0 });
    kernel.use({ name: 'a', version: '1.0.0', install() {}, onDestroy: destroyed });
    kernel.use({
      name: 'b',
      version: '1.0.0',
      install() {},
      onError() {
        throw new Error('onError failed');
      },
      onDestroy() {
        throw new Error('destroy failed');
      },
    });

    await kernel.destroy();

    expect(destroyed).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      "[ERROR] Error in onError of plugin 'b':",
      expect.objectContaining({ message: 'onError failed' })
    );
  });
});
