# TECH-032 Metrics and Health Checks Design

## Goal

Add low-cardinality Prometheus metrics and separate liveness/readiness contracts to the NestJS API without changing business behavior or exposing sensitive request data.

## Architecture

The API will gain two isolated modules: `MetricsModule` for Prometheus collection and exposure, and `HealthModule` for liveness/readiness. Metrics will use a private `prom-client` registry rather than the global registry so tests and application instances remain isolated. Health checks will use `@nestjs/terminus` for module integration while keeping the public response contract deliberately smaller than Terminus diagnostic output.

HTTP instrumentation will use a global Express middleware plus a global Nest interceptor. The middleware starts timing and a provisional `<unmatched>` in-flight observation before route handling, then records the final result once on the first `finish` or `close` event. When Nest resolves a matched controller route, the interceptor promotes the provisional gauge observation to the normalized route pattern. Instrumentation errors are swallowed so observability cannot convert a successful business response into an error.

## Metrics registry

The private registry will contain:

- `balance_api_http_requests_total`, a counter labeled by `method`, `route`, and `status_class`.
- `balance_api_http_request_duration_seconds`, a histogram with the same labels and buckets `0.005`, `0.01`, `0.025`, `0.05`, `0.1`, `0.25`, `0.5`, `1`, `2.5`, and `5` seconds.
- `balance_api_http_requests_in_flight`, a gauge labeled by `method` and `route`. It begins at `<unmatched>`, moves atomically to the normalized route once the global interceptor runs, and is decremented by the middleware's single finalizer. `status_class` is intentionally absent because no response status exists while a request is in flight.
- Standard `prom-client` process metrics, including supported Node.js event-loop metrics. Unsupported runtime metrics are omitted by `prom-client` rather than emulated.

HTTP methods will map to a fixed allowlist (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`) with all other values mapped to `OTHER`. Status codes will map to `1xx`, `2xx`, `3xx`, `4xx`, `5xx`, or `unknown`.

The route label will be read only from `request.route.path` after Nest/Express routing. A validated route pattern is used as-is; absent or invalid patterns become `<unmatched>`. Concrete URLs, query strings, headers, cookies, request bodies, identifiers, personal data, and financial data are never read into labels.

Requests whose resolved pathname is `/internal/metrics`, `/health/live`, or `/health/ready` are excluded from all three HTTP metrics.

## Metrics endpoint security

`GET /internal/metrics` will accept only `Authorization: Bearer <METRICS_TOKEN>`. Missing configuration, missing or malformed authorization, and invalid credentials all return the same `404` response so the endpoint does not announce its existence.

Token comparison will use constant-time byte comparison. Unequal byte lengths will be handled without calling `timingSafeEqual` on mismatched buffers. The token will never be logged, returned, used as a metric label, or included in example configuration.

On success the endpoint returns the private registry in Prometheus text format with the registry's content type.

## Health checks

`GET /health/live` returns exactly `200 {"status":"ok"}` and performs no database or external dependency work.

`GET /health/ready` performs only `SELECT 1` through `PrismaService.$queryRawUnsafe`. The database operation races against a 500 ms timer. Success returns exactly `200 {"status":"ok"}`. Timeout or database failure returns exactly `503 {"status":"unavailable"}`.

The readiness response never includes dependency names, hostnames, errors, versions, or timings. A timed-out database promise will have a rejection handler attached so a later failure cannot become an unhandled rejection. The timeout bounds the HTTP response; it does not claim to cancel an already dispatched PostgreSQL query.

## Failure behavior

Metric update and route-normalization failures are caught locally and ignored. Listener finalization is idempotent to prevent double observation when both `finish` and `close` fire. A connection closed before normal completion still executes the finalizer and cannot leave observation state incremented.

Metrics endpoint serialization errors remain internal server errors, but no business endpoint depends on registry availability. Health failures are intentionally translated to the minimal readiness contract.

## Testing

Automated tests will verify:

- valid, missing, malformed, and invalid metrics authorization;
- Prometheus content type and required metric names;
- 2xx, 4xx, and 5xx observations;
- normalized cardinality across at least twenty concrete IDs;
- `<unmatched>` handling and exclusion of internal metrics and health routes;
- absence of tokens, cookies, headers, query values, payloads, concrete IDs, personal data, and financial values;
- idempotent finalization for finished and prematurely closed requests;
- liveness without a Prisma call;
- readiness success, controlled database failure, and a 500 ms timeout plus test overhead;
- minimal health response bodies;
- existing TECH-009 logging behavior and one completion log per request.

Unit tests will cover normalization and finalization mechanics without opening a browser. E2E tests will use Nest's in-memory HTTP server through Supertest; they will not start the development server, control a browser, or use Playwright.

## Configuration and documentation

`prom-client@15.1.3` and `@nestjs/terminus@10.3.0` will be installed normally, without `--force`. `.env.example` and the README will document `METRICS_TOKEN`, the bearer contract, endpoint responses, metric names, allowed labels, exclusions, and the readiness timeout. The example token remains blank or clearly nonfunctional.

## Scope boundaries

This change does not add Prometheus infrastructure, Grafana, exporters, dashboards, PromQL, alerting, tracing, additional logging, business-contract changes, or any AI integration or modification.
