/**
 * @oxog/health - Defaults and missing-input edge cases
 * (CLI flags without values, router base paths, bare requests, threshold resets)
 */

import { describe, it, expect, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { parseArgs } from '../../src/plugins/optional/cli.js';
import { createRouter } from '../../src/core/router.js';
import { createAggregator } from '../../src/core/aggregator.js';
import { getHeaders, getPathname, getQuery, parseAcceptHeader } from '../../src/utils/http.js';

function mockRes(writableEnded = false): ServerResponse {
  return {
    writableEnded,
    statusCode: 200,
    writeHead: vi.fn(),
    setHeader: vi.fn(),
    end: vi.fn(),
  } as unknown as ServerResponse;
}

describe('parseArgs with a trailing flag that has no value', () => {
  it.each([
    ['-h', 'host', '0.0.0.0'],
    ['--interval', 'interval', undefined],
    ['-t', 'timeout', undefined],
    ['--config', 'config', undefined],
    ['-f', 'format', 'table'],
    ['--url', 'url', undefined],
  ] as const)('%s keeps the default %s', (flag, key, expected) => {
    const args = parseArgs(['check', flag]);
    expect(args.command).toBe('check');
    expect(args[key]).toBe(expected);
  });

  it('ignores unknown flags and extra positionals', () => {
    expect(parseArgs(['check', '--unknown', 'http://a', 'http://b']).url).toBe('http://a');
    expect(parseArgs(['serve', 'http://a']).url).toBeUndefined();
  });
});

describe('Router defaults', () => {
  it('a base path ending in "/" is joined without a double slash', () => {
    const router = createRouter({ basePath: '/api/' });
    const handler = vi.fn();
    router.get('health', handler);
    expect(router.getRoutes().map((r) => r.path)).toEqual(['/api/health']);
    expect(
      router.handle(
        { method: 'GET', url: '/api/health', headers: {} } as unknown as IncomingMessage,
        mockRes()
      )
    ).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a request without method/url is GET / and a bare query string is the root path', () => {
    const router = createRouter();
    const handler = vi.fn();
    router.get('/', handler);
    expect(router.handle({ headers: {} } as unknown as IncomingMessage, mockRes())).toBe(true);
    expect(
      router.handle(
        { method: 'GET', url: '?verbose=1', headers: {} } as unknown as IncomingMessage,
        mockRes()
      )
    ).toBe(true);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('a wildcard route with a parameter still matches deeper paths', () => {
    const router = createRouter();
    const handler = vi.fn();
    router.get('/files/:id/*', handler);
    expect(
      router.handle(
        { method: 'GET', url: '/files/7/a/b', headers: {} } as unknown as IncomingMessage,
        mockRes()
      )
    ).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('a rejected async handler does not touch a response that already ended', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const router = createRouter();
    router.get('/late', async () => {
      throw new Error('after end');
    });
    const res = mockRes(true);
    router.handle({ method: 'GET', url: '/late', headers: {} } as unknown as IncomingMessage, res);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(errorSpy).toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    errorSpy.mockRestore();
  });
});

describe('HTTP helpers on bare requests', () => {
  const bare = { headers: { a: 'x', b: undefined } } as unknown as IncomingMessage;

  it('skip undefined headers and default url, host and accept', () => {
    expect(getHeaders(bare)).toEqual({ a: 'x' });
    expect(getPathname(bare)).toBe('/');
    expect(getQuery(bare)).toEqual({});
    expect(parseAcceptHeader(bare)).toBe('any');
  });
});

describe('Aggregator.setThresholds', () => {
  it('falls back to the defaults for omitted values', () => {
    const aggregator = createAggregator({ healthy: 90, degraded: 40 });
    aggregator.setThresholds({});
    expect(aggregator.getThresholds()).toEqual(createAggregator().getThresholds());
  });
});
