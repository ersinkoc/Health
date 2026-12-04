# @oxog/health

> Zero-dependency health check server with Kubernetes-compatible probes and metrics exposure

[![npm version](https://img.shields.io/npm/v/@oxog/health.svg)](https://npmjs.com/package/@oxog/health)
[![License](https://img.shields.io/npm/l/@oxog/health.svg)](LICENSE)
[![CI](https://github.com/ersinkoc/Health/actions/workflows/ci.yml/badge.svg)](https://github.com/ersinkoc/Health/actions/workflows/ci.yml)

## Features

- **Zero Dependencies** - Built entirely from scratch using only Node.js built-in modules
- **Kubernetes Probes** - Native support for liveness and readiness probes
- **Prometheus Metrics** - Built-in metrics at `/metrics` endpoint
- **Health Scoring** - Weighted scoring with configurable thresholds
- **Plugin Architecture** - Extensible micro-kernel design
- **TypeScript** - 100% TypeScript with strict mode
- **CLI Interface** - Command-line tools for serving and checking
- **Tested** - 99% line coverage, enforced in CI

## Install

```bash
npm install @oxog/health
```

## Quick Start

```typescript
import { health } from '@oxog/health';

const server = await health.serve({
  port: 9000,
  checks: {
    // Resolving with any value (e.g. 'PONG') = healthy; throwing, rejecting or false = unhealthy
    database: () => db.ping(),
    redis: () => redis.ping(),
    // Return a CheckResult to report 'degraded' or attach metadata
    queue: async () => {
      const lag = await queue.lag();
      return { status: lag > 1000 ? 'degraded' : 'healthy', metadata: { lag } };
    },
  },
});

console.log(`Server running on http://0.0.0.0:${server.port}`);
```

## Endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /health` | Full health status with all checks. `200` when healthy or degraded, `503` when unhealthy |
| `GET /ready` | Kubernetes readiness probe. `200 {"ready":true}`, or `503 {"ready":false,"failed":[...]}` when a critical check fails or the overall status is unhealthy; `503` while the server is closing |
| `GET /live` | Kubernetes liveness probe (always `200` while the process answers) |
| `GET /metrics` | Prometheus text, or JSON with `Accept: application/json` |

With `basePath` (for example `'/api'`) the endpoints are served only under it
(`/api/health`); unprefixed paths answer `404`. Query strings are ignored for routing (`/health?verbose=1` works). All responses
are sent with `Cache-Control: no-store`.

## Checks

A check is a function (or `{ handler, ... }` object) that may return or resolve to
any value (the `CheckHandler` type accepts any value since 1.1.1):

- nothing, `true`, or any other value (e.g. `'PONG'` from `redis.ping()`) → `healthy`
- `false` → `unhealthy`
- a `CheckResult` (`{ status: 'healthy' | 'degraded' | 'unhealthy', latency?, metadata?, error? }`)

A check that throws, rejects or exceeds its `timeout` is reported as
`unhealthy` with an `error` message; it never crashes the server. Failed checks
are retried `retries` times, but a timed-out check is not retried, so a hanging
dependency holds a request up for at most `timeout` ms. Passwords in URLs
(`postgres://user:***@host`) and `password=`/`token=`-style values are redacted
from error messages before they are returned; stack traces are never returned.

Errors thrown by your other callbacks: a kernel event listener (`kernel.on(...)`) that throws
or rejects is logged with `console.error` and the other listeners still run; a plugin's failing
`onInit` or `onDestroy` is passed to its `onError` (`onInit` also rejects `kernel.init()`, and
`destroy()` carries on, logging the failure when the plugin has no `onError`); a router handler
that throws or rejects is logged and answered with `500`.

### Status and score

Each check scores 100 (healthy), 50 (degraded) or 0 (unhealthy). The overall
score is the weighted average using each check's `weight` (default: an equal
share). The status is `unhealthy` when any `critical` check is unhealthy;
otherwise `healthy` when score >= `thresholds.healthy` (80), `degraded` when
score >= `thresholds.degraded` (50), else `unhealthy`.

### Execution, caching and shutdown

- Checks run concurrently; `concurrency` caps how many run at once.
- Concurrent requests share one run of the checks, and a check never runs
  twice at the same time. With `cacheTtl`, results younger than the TTL are
  served without running the checks again.
- Each check also runs every `interval` (per-check `interval` overrides the
  global one; `0` disables the timer). The timers do not keep the process alive.
- `server.close()` makes `/ready` answer `503`, clears all timers, closes idle
  keep-alive connections and resolves once in-flight requests are done.

## CLI Usage

```bash
# Start server
npx @oxog/health serve --port 9000

# Check remote endpoint (request timeout: --timeout, default 5000 ms)
npx @oxog/health check http://localhost:9000/health --format json

# Exit codes: 0=healthy, 1=degraded, 2=unhealthy, 3=error
```

## Documentation

- [Documentation](https://health.oxog.dev)
- [Examples](examples/)
- [API Reference](https://health.oxog.dev/api)
- [Plugin Guide](https://health.oxog.dev/plugins)

## License

MIT License - see [LICENSE](LICENSE) for details.
