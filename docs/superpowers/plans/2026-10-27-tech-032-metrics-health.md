# TECH-032 Metrics and Health Checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose protected low-cardinality Prometheus metrics and minimal liveness/readiness endpoints without changing business behavior or leaking request data.

**Architecture:** A private `prom-client` registry owns process and HTTP metrics. Express middleware owns request timing and idempotent `finish`/`close` finalization, while a Nest interceptor replaces the provisional `<unmatched>` in-flight label with the resolved route pattern. A separate health module exposes dependency-free liveness and a 500 ms bounded PostgreSQL `SELECT 1` readiness probe.

**Tech Stack:** NestJS 10, Express, Prisma 5, `prom-client@15.1.3`, `@nestjs/terminus@10.3.0`, Jest 29, Supertest 7.

---

## File structure

- Create `src/metrics/metrics.constants.ts`: metric names, buckets, allowed methods, internal-route exclusions, and request state symbol/types.
- Create `src/metrics/metrics.service.ts`: private registry, standard metrics, HTTP metric operations, token validation, and exposition.
- Create `src/metrics/metrics.middleware.ts`: request start, timing, provisional in-flight observation, and one-time finalization.
- Create `src/metrics/metrics.interceptor.ts`: promote the provisional route label to the Nest-resolved route pattern.
- Create `src/metrics/metrics.controller.ts`: protected Prometheus exposition endpoint.
- Create `src/metrics/metrics.module.ts`: module wiring and global middleware registration.
- Create `src/metrics/metrics.service.spec.ts`: normalization, token, registry, and failure-isolation unit tests.
- Create `src/metrics/metrics.middleware.spec.ts`: `finish`/`close` idempotency and route-promotion unit tests.
- Create `src/health/health.service.ts`: bounded database readiness probe.
- Create `src/health/health.controller.ts`: exact public health response contracts.
- Create `src/health/health.module.ts`: Terminus and Prisma integration.
- Create `src/health/health.service.spec.ts`: success, failure, timeout, and liveness-isolation tests.
- Create `test/observability.e2e-spec.ts`: endpoint security, content, cardinality, privacy, status classes, exclusions, and minimal health bodies.
- Modify `src/app.module.ts`: import the metrics and health modules.
- Modify `package.json` and `package-lock.json`: add exact production dependencies.
- Modify `.env.example`: document a blank `METRICS_TOKEN`.
- Modify `README.md`: document endpoint contracts and metric safety rules.

## Task 1: Install exact dependencies

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`

- [ ] **Step 1: Confirm neither dependency is already present**

Run:

```bash
rtk npm ls prom-client @nestjs/terminus --depth=0
```

Expected: npm reports both packages absent.

- [ ] **Step 2: Install exact versions normally**

Run:

```bash
rtk npm install --save-exact prom-client@15.1.3 @nestjs/terminus@10.3.0
```

Expected: exit code 0; no `--force`, legacy-peer-deps, or audit suppression.

- [ ] **Step 3: Verify resolved versions**

Run:

```bash
rtk npm ls prom-client @nestjs/terminus --depth=0
```

Expected: `prom-client@15.1.3` and `@nestjs/terminus@10.3.0`.

- [ ] **Step 4: Stop at the commit boundary**

Suggested commit: `build(api): add metrics and health dependencies`. Do not run `git commit` without explicit user approval.

## Task 2: Build the isolated metrics registry

**Files:**
- Create: `src/metrics/metrics.constants.ts`
- Create: `src/metrics/metrics.service.ts`
- Test: `src/metrics/metrics.service.spec.ts`

- [ ] **Step 1: Write failing normalization and authorization tests**

Cover these exact expectations:

```ts
expect(normalizeMethod("GET")).toBe("GET");
expect(normalizeMethod("TRACE")).toBe("OTHER");
expect(normalizeStatusClass(201)).toBe("2xx");
expect(normalizeStatusClass(404)).toBe("4xx");
expect(normalizeStatusClass(503)).toBe("5xx");
expect(normalizeStatusClass(0)).toBe("unknown");
expect(normalizeRoute("/users/:id")).toBe("/users/:id");
expect(normalizeRoute("/users/private value")).toBe("<unmatched>");
expect(isExcludedPath("/internal/metrics")).toBe(true);
expect(isExcludedPath("/health/live")).toBe(true);
expect(isExcludedPath("/health/ready")).toBe(true);
```

Instantiate `MetricsService` with controlled environment objects and verify only the exact `Bearer` form succeeds; missing config, missing header, malformed schemes, unequal lengths, and wrong same-length tokens all fail without throwing.

- [ ] **Step 2: Run the test and verify it fails**

Run:

```bash
rtk npm test -- --runInBand src/metrics/metrics.service.spec.ts
```

Expected: FAIL because the metrics files do not exist.

- [ ] **Step 3: Add constants and pure normalization helpers**

Define:

```ts
export const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5,
] as const;
export const UNMATCHED_ROUTE = "<unmatched>";
export const REQUEST_METRICS_STATE = Symbol("balance.requestMetricsState");
export const HTTP_METHODS = new Set([
  "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS",
]);
export const EXCLUDED_PATHS = new Set([
  "/internal/metrics", "/health/live", "/health/ready",
]);
```

`normalizeRoute` must accept only route patterns matching `^\/[a-zA-Z0-9_:/.-]*$`; it must never fall back to `originalUrl`, `url`, or query data.

Define request state with `method`, current `route`, `startedAt`, `finalized`, and `excluded` fields. Do not include headers, body, URL, user, or response content.

- [ ] **Step 4: Implement `MetricsService` with a private registry**

Construct a new `Registry` per service instance. Register:

```ts
new Counter({
  name: "balance_api_http_requests_total",
  help: "Completed Balance API HTTP requests",
  labelNames: ["method", "route", "status_class"],
  registers: [registry],
});
new Histogram({
  name: "balance_api_http_request_duration_seconds",
  help: "Balance API HTTP request duration in seconds",
  labelNames: ["method", "route", "status_class"],
  buckets: [...HTTP_DURATION_BUCKETS],
  registers: [registry],
});
new Gauge({
  name: "balance_api_http_requests_in_flight",
  help: "Balance API HTTP requests currently in flight",
  labelNames: ["method", "route"],
  registers: [registry],
});
```

Call `collectDefaultMetrics({ register: registry })` so Node-supported process, event-loop lag, and event-loop utilization metrics are collected. Add narrow methods `startInFlight`, `moveInFlight`, and `complete`; each method catches its own metric-library errors and returns without throwing.

Token validation must parse exactly one nonempty bearer token and compare UTF-8 buffers only after checking equal byte length:

```ts
if (!expected || !presented || expectedBuffer.length !== presentedBuffer.length)
  return false;
return timingSafeEqual(expectedBuffer, presentedBuffer);
```

Expose `contentType` and `metrics()` without exposing the registry publicly.

- [ ] **Step 5: Verify unit tests pass**

Run:

```bash
rtk npm test -- --runInBand src/metrics/metrics.service.spec.ts
```

Expected: PASS and no global-registry duplicate-name errors across repeated service construction.

- [ ] **Step 6: Stop at the commit boundary**

Suggested commit: `feat(api): add isolated Prometheus registry`. Do not run `git commit` without explicit user approval.

## Task 3: Instrument the real HTTP lifecycle

**Files:**
- Create: `src/metrics/metrics.middleware.ts`
- Create: `src/metrics/metrics.interceptor.ts`
- Test: `src/metrics/metrics.middleware.spec.ts`

- [ ] **Step 1: Write failing lifecycle tests**

Use `EventEmitter`-based response doubles and verify:

- a normal request increments `<unmatched>` immediately;
- interceptor promotion calls `moveInFlight(method, "<unmatched>", "/users/:id")` once;
- `finish` records one completion and decrements the current route;
- `close` records one completion when `finish` never fires;
- firing both events records and decrements exactly once;
- excluded paths never call any metric operation;
- thrown metric-service methods do not escape middleware or interceptor calls.

- [ ] **Step 2: Run the test and verify it fails**

Run:

```bash
rtk npm test -- --runInBand src/metrics/metrics.middleware.spec.ts
```

Expected: FAIL because middleware and interceptor are absent.

- [ ] **Step 3: Implement middleware start and idempotent finalization**

The middleware must:

1. derive exclusion only by exact comparison with `request.path`;
2. normalize the method and store `process.hrtime.bigint()`;
3. increment `{ method, route: "<unmatched>" }` for included requests;
4. attach the same finalizer with `response.once("finish", finalize)` and `response.once("close", finalize)`;
5. return immediately if `state.finalized` is already true;
6. decrement the current in-flight label and record counter/histogram using `response.statusCode` and elapsed seconds;
7. wrap the whole observability path in `try/catch`, always call `next()`, and never read request secrets.

- [ ] **Step 4: Implement global interceptor route promotion**

The interceptor reads only `request.route?.path`, normalizes it, and, before returning `next.handle()`, moves the gauge from the stored current route to the resolved route when they differ. If state is absent, excluded, or already finalized, it does nothing. Any instrumentation exception is swallowed and business execution continues.

- [ ] **Step 5: Verify lifecycle tests pass**

Run:

```bash
rtk npm test -- --runInBand src/metrics/metrics.middleware.spec.ts
```

Expected: PASS with exactly one completion for the combined `finish`/`close` case.

- [ ] **Step 6: Stop at the commit boundary**

Suggested commit: `feat(api): instrument HTTP metrics lifecycle`. Do not run `git commit` without explicit user approval.

## Task 4: Expose the protected metrics endpoint and wire the module

**Files:**
- Create: `src/metrics/metrics.controller.ts`
- Create: `src/metrics/metrics.module.ts`
- Modify: `src/app.module.ts`
- Test: `test/observability.e2e-spec.ts`

- [ ] **Step 1: Write failing e2e security and exposition tests**

Build a Nest testing application with `METRICS_TOKEN=test-metrics-token-with-32-bytes` set only for the test lifecycle. Verify:

```ts
await request(server).get("/internal/metrics").expect(404);
await request(server)
  .get("/internal/metrics")
  .set("Authorization", "Basic invalid")
  .expect(404);
await request(server)
  .get("/internal/metrics")
  .set("Authorization", "Bearer wrong-token")
  .expect(404);
const response = await request(server)
  .get("/internal/metrics")
  .set("Authorization", `Bearer ${token}`)
  .expect(200);
expect(response.headers["content-type"]).toContain("text/plain");
expect(response.text).toContain("balance_api_http_requests_total");
expect(response.text).toContain("balance_api_http_request_duration_seconds");
expect(response.text).toContain("balance_api_http_requests_in_flight");
```

- [ ] **Step 2: Run the e2e test and verify it fails**

Run:

```bash
rtk npm run test:e2e -- --runInBand test/observability.e2e-spec.ts
```

Expected: FAIL with `/internal/metrics` not found.

- [ ] **Step 3: Implement the controller**

Use `@Controller("internal")` and `@Get("metrics")`. Read only `request.headers.authorization`. For every unauthorized case throw `new NotFoundException()`; do not use 401/403 or `WWW-Authenticate`. On success set `response.type(metricsService.contentType)` and send `await metricsService.metrics()`.

- [ ] **Step 4: Implement module wiring**

`MetricsModule` must implement `NestModule`, apply `MetricsMiddleware` to `forRoutes("*")`, provide `MetricsService`, and register `MetricsInterceptor` using `APP_INTERCEPTOR`. Import `MetricsModule` and `HealthModule` near `LoggingModule` in `AppModule`; do not touch business or AI modules.

- [ ] **Step 5: Verify security tests pass**

Run:

```bash
rtk npm run test:e2e -- --runInBand test/observability.e2e-spec.ts
```

Expected: current security/exposition cases PASS.

- [ ] **Step 6: Stop at the commit boundary**

Suggested commit: `feat(api): expose protected metrics endpoint`. Do not run `git commit` without explicit user approval.

## Task 5: Add exact liveness and bounded readiness

**Files:**
- Create: `src/health/health.service.ts`
- Create: `src/health/health.controller.ts`
- Create: `src/health/health.module.ts`
- Create: `src/health/health.service.spec.ts`
- Modify: `src/app.module.ts`
- Modify: `test/observability.e2e-spec.ts`

- [ ] **Step 1: Write failing health unit tests**

Use a Prisma double whose `$queryRawUnsafe` is a Jest mock. Verify:

- `live()` returns `{ status: "ok" }` and never calls Prisma;
- a resolved query produces `{ status: "ok" }`;
- a rejected query produces `{ status: "unavailable" }` with a 503 result at the controller boundary;
- a never-settling query reaches unavailable after at least 500 ms under fake timers;
- the SQL call is exactly `$queryRawUnsafe("SELECT 1")`.

- [ ] **Step 2: Run the unit test and verify it fails**

Run:

```bash
rtk npm test -- --runInBand src/health/health.service.spec.ts
```

Expected: FAIL because the health files do not exist.

- [ ] **Step 3: Implement bounded readiness**

`HealthService.ready()` must attach handlers to the database promise before racing it against the timer:

```ts
const database = this.prisma.$queryRawUnsafe("SELECT 1").then(
  () => true,
  () => false,
);
let timeout: NodeJS.Timeout;
const timedOut = new Promise<boolean>((resolve) => {
  timeout = setTimeout(() => resolve(false), 500);
});
try {
  return await Promise.race([database, timedOut]);
} finally {
  clearTimeout(timeout!);
}
```

Do not return or log the caught error, database host, latency, query result, or dependency name.

- [ ] **Step 4: Implement exact controller contracts**

`GET /health/live` returns `{ status: "ok" }`. `GET /health/ready` returns `{ status: "ok" }` on true; otherwise it sets HTTP 503 and returns `{ status: "unavailable" }`. Avoid throwing a diagnostic Terminus exception because the body must remain exact.

`HealthModule` imports `TerminusModule` and `PrismaModule`, provides the service, and declares the controller.

- [ ] **Step 5: Add e2e assertions**

Override `PrismaService` with controlled doubles in separate test application instances and assert exact status/body pairs. Record elapsed wall time for a never-settling query and require the response below a conservative ceiling such as 750 ms while remaining at least 500 ms. Assert the live request leaves the Prisma mock untouched.

- [ ] **Step 6: Run unit and e2e health tests**

Run:

```bash
rtk npm test -- --runInBand src/health/health.service.spec.ts
rtk npm run test:e2e -- --runInBand test/observability.e2e-spec.ts
```

Expected: PASS with exact minimal bodies.

- [ ] **Step 7: Stop at the commit boundary**

Suggested commit: `feat(api): add live and ready health checks`. Do not run `git commit` without explicit user approval.

## Task 6: Complete cardinality, privacy, failure, and regression coverage

**Files:**
- Modify: `test/observability.e2e-spec.ts`
- Modify if required by test evidence: `src/metrics/metrics.middleware.ts`
- Modify if required by test evidence: `src/metrics/metrics.interceptor.ts`
- Modify if required by test evidence: `src/metrics/metrics.service.ts`

- [ ] **Step 1: Add route fixtures for 2xx, 4xx, 5xx, and parameterized IDs**

Create a test-only controller with a parameterized `GET /metric-fixture/:id`, a controlled 400 route, and a thrown-error 500 route. Send twenty distinct IDs and requests containing query strings, cookies, authorization, payload-like values, personal data, and financial-looking values.

- [ ] **Step 2: Assert exact series behavior**

Fetch metrics with the valid bearer token and assert:

- counter and histogram have `2xx`, `4xx`, and `5xx` observations;
- all twenty IDs aggregate under `route="/metric-fixture/:id"`;
- none of the twenty concrete IDs appear anywhere;
- no query, cookie, bearer token, payload, email-like string, or financial value appears;
- `/internal/metrics`, `/health/live`, and `/health/ready` do not appear as route labels;
- an unknown route appears only as `<unmatched>`;
- gauge samples settle back to zero after requests complete.

- [ ] **Step 3: Add a closed-connection test without a browser**

Use Node's `http.request` against the ephemeral Nest test server, start a deliberately delayed test-only route, destroy the client request, then fetch metrics normally. Assert the in-flight gauge for that route returns to zero. This is an automated Node HTTP test, not a functional browser test and does not start the development server.

- [ ] **Step 4: Run observability e2e coverage**

Run:

```bash
rtk npm run test:e2e -- --runInBand test/observability.e2e-spec.ts
```

Expected: PASS for security, privacy, cardinality, status class, exclusion, abort, and health cases.

- [ ] **Step 5: Run TECH-009 logging regression**

Run:

```bash
rtk npm run test:e2e -- --runInBand test/logging.e2e-spec.ts
```

Expected: PASS with exactly one `http_request_completed` event per request and no new sensitive fields.

- [ ] **Step 6: Stop at the commit boundary**

Suggested commit: `test(api): cover metrics privacy and health failures`. Do not run `git commit` without explicit user approval.

## Task 7: Document configuration and public contracts

**Files:**
- Modify: `.env.example`
- Modify: `README.md`

- [ ] **Step 1: Add a nonfunctional environment example**

Add:

```dotenv
# Opcional: bearer token privado para GET /internal/metrics; sem valor, a rota responde 404
METRICS_TOKEN=
```

Do not place a working or production-shaped secret in the repository.

- [ ] **Step 2: Document metrics**

Document the bearer request contract, uniform unauthorized 404, Prometheus content type, three required names, duration buckets, allowed labels, fixed method/status sets, `<unmatched>`, internal-route exclusions, standard process metrics, and the prohibition on sensitive data.

- [ ] **Step 3: Document health**

Document exact live and ready JSON/status pairs, that liveness has no dependency checks, and that readiness performs only `SELECT 1` with a 500 ms response timeout. State that health responses intentionally omit dependency details.

- [ ] **Step 4: Check documentation for accidental secrets**

Run:

```bash
rtk rg -n "METRICS_TOKEN=.+|Authorization: Bearer [A-Za-z0-9_-]{16,}" .env.example README.md
```

Expected: no populated token or token-like bearer example.

- [ ] **Step 5: Stop at the commit boundary**

Suggested commit: `docs(api): document metrics and health contracts`. Do not run `git commit` without explicit user approval.

## Task 8: Full automated verification and handoff

**Files:**
- Verify all modified files.

- [ ] **Step 1: Run focused unit tests**

Run:

```bash
rtk npm test -- --runInBand src/metrics/metrics.service.spec.ts src/metrics/metrics.middleware.spec.ts src/health/health.service.spec.ts
```

Expected: PASS.

- [ ] **Step 2: Run the full unit suite**

Run:

```bash
rtk npm test -- --runInBand
```

Expected: PASS, with database-dependent suites skipped only by their existing environment guards.

- [ ] **Step 3: Run applicable e2e suites**

Run:

```bash
rtk npm run test:e2e -- --runInBand
```

Expected: PASS. Do not start the API manually or operate a browser.

- [ ] **Step 4: Run lint and build**

Run:

```bash
rtk npm run lint
rtk npm run build
```

Expected: both exit 0 without force flags or suppression changes.

- [ ] **Step 5: Inspect the final diff**

Run:

```bash
rtk git diff --check
rtk git status --short
rtk git diff --stat
```

Expected: no whitespace errors; only TECH-032 implementation, tests, dependency lockfile, design/plan, and documentation changes.

- [ ] **Step 6: Report completion without committing**

Summarize changed files, exact verification results, any environment-skipped tests, and the required user-run manual validation route. Suggest final commit name `feat(api): add metrics and health checks` and wait for explicit approval before any `git commit`. A commit approval does not authorize `git push`.
