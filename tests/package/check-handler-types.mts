// Type test for CheckHandler, type-checked against the packed archive by
// scripts/check-package.mjs. Handlers may resolve to any value (only `false` and
// a CheckResult change the status), and returned object literals are still
// typed as CheckResult.
import health, { type CheckConfig, type CheckHandler, type CheckResult } from '@oxog/health';

declare const redis: { ping(): Promise<string> };
declare const db: {
  ping(): Promise<{ rows: unknown[] }>;
  query(sql: string): { rowCount: number };
};
declare class Pool {
  totalCount: number;
}
declare const pool: Pool;

export function start() {
  return health.serve({
    port: 9000,
    checks: {
      // 1.1.0 rejected these with TS2322
      redis: () => redis.ping(),
      database: { handler: () => db.ping(), critical: true },
      sync: () => db.query('SELECT 1'),
      pool: () => pool,
      count: async () => 42,
      nothing: () => null,
      // still accepted
      plain: async () => {
        await redis.ping();
      },
      flag: () => true,
      detailed: async () => ({ status: 'degraded', latency: 5, metadata: { lag: 3 } }),
    },
  });
}

export const asHandler: CheckHandler = () => redis.ping();
export const asConfig: CheckConfig = { handler: async () => 'PONG', timeout: 1000 };

// Object literals returned by a handler keep CheckResult's literal status type.
const degraded = (async () => ({ status: 'degraded', latency: 5 })) satisfies CheckHandler;
export async function resultOf(): Promise<CheckResult> {
  return await degraded();
}

// Not a function: still rejected.
// @ts-expect-error a check must be a handler function or a CheckConfig
export const notAHandler: CheckConfig = { handler: 'PONG' };
