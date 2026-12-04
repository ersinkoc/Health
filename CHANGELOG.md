# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- A plugin's `onError` hook ("called on error in this plugin") was never called: a failing `onInit` only rejected `kernel.init()` and a failing `onDestroy` was only logged. Both are now passed to the plugin's `onError`; `kernel.init()` still rejects with the `PluginError`, and `destroy()` still destroys the other plugins (it logs the failure when the plugin has no `onError`). An `onError` that itself throws or rejects is logged.

## [1.3.5] - 2026-12-04

### Fixed

- The kernel event bus (`kernel.on()`, `context.events.on()` / `once()`) logged a listener that threw, but a listener that returned a rejected promise, such as `kernel.on('check:completed', async (data) => save(data))` with a failing `save`, escaped as an unhandled promise rejection, which stops the process on Node 15 and later. Async listener rejections are now logged like synchronous throws.
- A `context.events.once()` listener that threw stayed subscribed and ran again on every later event; it is now removed before it runs.

## [1.3.4] - 2026-12-04

### Fixed

- `health.checkRemote(url, { timeout })` passed the timeout straight to `setTimeout`, which fires delays above 2^31 - 1 ms (about 24.8 days) at once, so `timeout: Infinity` or a 30-day timeout aborted the request after about 1 ms and reported a healthy service as `Request timed out after Infinityms`. The timer is now capped at 2^31 - 1 ms, as the check intervals already were.

## [1.3.3] - 2026-12-03

### Fixed

- A check registered with `register()` while `start()` was still pending got a
  second interval timer once the server started listening; the first one was
  never cleared, so the check kept running after `close()`. Scheduling a check
  now clears any timer it already had.
- With the runner plugin, an interval check that was still running when
  `kernel.destroy()` was called stored its result in `context.results` and
  emitted `check:completed` (feeding the history plugin) after the kernel was
  destroyed. Such late results are now dropped.

## [1.3.2] - 2026-12-02

## [1.3.1] - 2026-12-02

### Fixed

- With a `basePath` such as `'/api'`, the endpoints also answered without the
  prefix (`/health` was served like `/api/health`), because the router added the
  base path to request URLs. Only the prefixed paths match now; `/health` and the
  other unprefixed paths answer `404`. The same applies to `Router` /
  `createRouter({ basePath })`: `match()`/`handle()` take the full request path,
  and a route path is prefixed only when it does not already start with the base
  path as a whole segment (`'/apix'` becomes `'/api/apix'`).

## [1.3.0] - 2026-12-02

### Fixed

- Other methods than `GET`/`HEAD` (`POST`, `PUT`, `DELETE`, ...) on the health
  endpoints answered `404 Not Found`, as if the endpoint did not exist. They now
  answer `405 Method Not Allowed` with `Allow: GET, HEAD`; unknown paths still
  answer `404`.
- A check named `__proto__` was missing from the `checks` of the status output
  (`/health`, `server.status()`, `health.check()`): assigning it replaced the
  object's prototype instead of adding the key. With the runner plugin, a check
  named `constructor` (or another `Object.prototype` member) got `NaN` metrics.
  Such names now behave like any other; the output for other names is
  unchanged.
- `HEAD` requests to `/health`, `/ready`, `/live`, `/metrics` and `/status`
  answered `404`, so monitors and load balancers probing with `HEAD` saw a
  healthy service as down. `HEAD` is now answered like `GET` (same status and
  headers, no body); this also applies to routes of `Router`/`createRouter()`
  that have no explicit `HEAD` route.
- Calling `server.close()` while `server.start()` (or `serve()`) was still
  binding left the `start()` promise pending forever. It now rejects with a
  `ServerError` ("Server was closed before it started listening"), and the
  server can be started again later.
- Re-registering a check under the same name while its previous run was still
  in flight made the next status wait on the old run, whose result is
  discarded, so the new check was missing from `/health` (a failing critical
  check could report `healthy`) and did not run until its next interval. The
  new check now runs right away.
- A check `timeout` above 2147483647 ms (about 24.8 days), including
  `Infinity`, overflowed the timer and failed every check after 1 ms. Such
  timeouts are now capped at the timer limit.

## [1.2.0] - 2026-12-02

### Changed

- `RequestHandler` (the handler type of `Router` / `createRouter()`) is now
  `(req, res) => void | Promise<void>`, documenting what the router already did:
  async handlers are awaited for errors and a rejection is answered with 500.
  `Route.handler` (from `getRoutes()`) keeps its `(req, res) => void` type.
- `package.json` gains `typesVersions`, so TypeScript's legacy `node10` module
  resolution finds the types of `@oxog/health/plugins`.

### Internal

- Tooling: adopted oxog-standard (ESLint 10 with typescript-eslint
  recommended-type-checked, TypeScript 5.9, managed CI and Trusted Publishing
  release workflows, packed-archive checks with publint and Are The Types Wrong).
  Lint fixes in `src` are type-only, except the internal `request:health` event
  handler, which no longer returns its (ignored) promise.

## [1.1.1] - 2026-12-01

### Fixed

- The `CheckHandler` type only allowed handlers returning `void`, `boolean` or a `CheckResult`, so checks written the way the README shows them (`redis: () => redis.ping()` with `ping(): Promise<string>`, or a driver call resolving to a result object) failed to compile with TS2322, although at runtime any resolved value already counted as healthy. Handlers may now return or resolve to any value (new exported type `CheckHandlerResult`); object literals returned from a handler are still typed as `CheckResult`, so `status` keeps its `'healthy' | 'degraded' | 'unhealthy'` type.

## [1.1.0] - 2026-11-30

### Fixed

- **ESM and the `health` CLI could not start a server.** `serve()`/`start()`
  used `require('http')`, which throws `Dynamic require of "http" is not
  supported` in the ESM build and in the `health` bin (`npx @oxog/health
  serve`). Only CommonJS `require('@oxog/health')` worked.
- `health.check()` dropped checks that threw, rejected or timed out from the
  result and could report `healthy`; it also ignored `critical` and `weight`.
  The same applied to `CheckRunner.runAll()` / `runChecks()` (parallel mode),
  which now return failing checks as `unhealthy` results in both parallel and
  sequential mode (sequential mode used to reject).
- Configured check `weight`s (and per-check `interval`s) were ignored by the
  server; every check got an equal share of the score.
- A timed-out check was reported as `CHECK_FAILED` ("Promise timed out") and
  retried, so a hanging dependency held `/health` for
  `timeout × (retries + 1)` plus back-off. Timeouts now fail with
  `CheckTimeoutError` (`CHECK_TIMEOUT`) after one attempt.
- Failure messages were wrapped twice (`Check 'x' failed: Check 'x' failed: ...`).
- A handler resolving with a value that is not a `CheckResult` (e.g. `'PONG'`
  from `redis.ping()`, as in the docs' `database: () => db.ping()`) was scored
  unhealthy with no status; it is now healthy.
- Routes did not match when the URL had a query string (`/health?x=1` → 404),
  and a `basePath` without a trailing slash (`'/api'`) registered `/apihealth`.
- `runWithConcurrency()` returned before most checks finished and lost their
  results; the internal `mapLimit` helper did not bound concurrency.
- Check names containing `"`, `\` or newlines could inject lines into the
  Prometheus output; label values are now escaped.
- `health.checkRemote()` left its timer running after a failed request (keeping
  the process alive for the whole timeout), did not apply the timeout to the
  response body, and ignored the documented `fetch` option.
- `kernel.destroy()` did not close the server started by `httpPlugin` /
  `httpPluginWithOptions`.
- `runnerPlugin`: failing interval checks kept their previous (possibly
  healthy) result, `check:completed` was never emitted (so `historyPlugin`
  recorded nothing), destroying one kernel stopped the timers of every other
  kernel, and `interval: 0` fell back to the global interval.
- `historyPlugin` trends were inverted (`improving` reported as `degrading`).
- `server.start()` could not be retried after a failed listen (e.g.
  `EADDRINUSE`): it kept answering "Server is already started".
- `VERSION` and `health --version` reported `1.0.0`.
- `health check` had no request timeout and crashed on responses without
  `checks`; `--quiet` did nothing.

### Added

- `ServeOptions.concurrency` (max checks running at once) and
  `ServeOptions.cacheTtl` (reuse results for N ms).
- Concurrent `/health`, `/ready`, `/metrics` requests share one run of the
  checks, and a check never runs twice at the same time.
- `/ready` answers `503 {"ready": false, "failed": [...]}` (as documented) and
  `503` while `server.close()` is in progress.
- `health_check_total{name}` in `/metrics` counts real executions.
- `CheckRunner.runSafe()`; type exports `CheckResult`, `CheckStatus`,
  `HealthContext`, `EventBus`, `Logger`, `Metrics`, `CheckMetrics`.
- `Plugin.onDestroy` receives the kernel context.

### Changed

- `GET /health` (and `/status`) answers **503 when the status is
  `unhealthy`** instead of always 200. Degraded stays 200. Clients that treat
  any non-2xx as an error (load balancers, `curl -f`) now see unhealthy
  services as down; `health check` and `checkRemote()` still read the body.
- Error messages in responses have passwords in URLs and `password=`/`token=`
  style values replaced with `***`.
- Responses carry `Cache-Control: no-store`; `server.close()` also closes idle
  keep-alive connections; interval timers are `unref()`ed.
- The metrics plugin's `formatPrometheusMetrics` no longer emits
  `health_check_total` with random placeholder values.
- `--config`, `--check-db` and `--check-redis` were never implemented; they
  are removed from `--help` and print a warning when used.
- Packaging: shared code is emitted once (code splitting), so `@oxog/health`
  and `@oxog/health/plugins` export the same plugin objects; `./package.json`
  is exported. Release checks run lint, typecheck, tests with coverage, build
  and an install test of the packed archive.

## [1.0.1] - 2025-01-08

### Changed

- Improved test coverage from 93% to 98%+
- Added 72 test files with 741 total tests
- Updated coverage thresholds: 98% lines, 98% functions, 95% branches

### Added

- New test files for comprehensive coverage:
  - `check-runner-concurrency-limit.test.ts` - Concurrency limit tests
  - `history-plugin-event.test.ts` - History plugin event handling
  - `router-no-match.test.ts` - Router no-match scenarios
  - `serve-function.test.ts` - serve() function integration tests
  - `history-trends-edge.test.ts` - History trends edge cases
  - `server-json-metrics.test.ts` - JSON metrics format tests
  - `http-plugin-request-health.test.ts` - HTTP plugin events
  - `kernel-logger-debug.test.ts` - Kernel logger debug method
  - `aggregator-plugin-methods.test.ts` - Aggregator plugin methods
  - `runner-plugin-run-method.test.ts` - Runner plugin run method
  - `metrics-plugin-formats.test.ts` - Metrics plugin formats
  - `kernel-logger-error-data.test.ts` - Logger error with data
  - `aggregator-edge-coverage.test.ts` - Aggregator edge cases
  - `interval-parser-invalid.test.ts` - Invalid interval parsing
  - `router-middleware-end.test.ts` - Router middleware response
  - `server-interval-coverage.test.ts` - Server interval checks
  - `check-runner-timeout-in-retry.test.ts` - Timeout in retry
  - `http-utils-edge.test.ts` - HTTP utils edge cases
  - `promise-retry-exhaust.test.ts` - Promise retry exhaustion
  - `time-relative-singular.test.ts` - Time relative singular forms
  - `thresholds-reset.test.ts` - Thresholds reset functionality

### Fixed

- Improved test coverage for edge cases in aggregator, router, and server modules
- Enhanced coverage for utility functions (http, promise, time)
- Better testing of plugin lifecycle and event handling

## [1.0.0] - 2024-01-15

### Added

- Initial release of @oxog/health
- Zero-dependency HTTP health server
- Kubernetes-compatible liveness and readiness probes
- Custom health checks with timeout and retry support
- Graceful degradation with health scoring
- Prometheus-compatible metrics
- CLI interface for serving and checking
- Plugin architecture with micro-kernel design
- 100% TypeScript with strict mode
- Comprehensive test suite with 100% coverage

### Core Features

- `health.serve()` - Start health server
- `health.check()` - One-shot health check
- `health.checkRemote()` - Check remote endpoint
- `health.create()` - Create custom kernel

### Endpoints

- `GET /health` - Full health status
- `GET /ready` - Readiness probe
- `GET /live` - Liveness probe
- `GET /metrics` - Prometheus/JSON metrics

### Plugins

- `http` - HTTP server plugin
- `runner` - Check runner plugin
- `aggregator` - Status aggregator plugin
- `metrics` - Metrics plugin (optional)
- `cli` - CLI plugin (optional)
- `thresholds` - Custom thresholds (optional)
- `history` - Check history (optional)
