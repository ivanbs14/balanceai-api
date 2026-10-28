import {
  EVENT_LOOP_MONITORING_PRECISION_MS,
  isExcludedPath,
  normalizeMethod,
  normalizeRoute,
  normalizeStatusClass,
} from "./metrics.constants";
import { MetricsService } from "./metrics.service";

describe("metrics normalization", () => {
  it("uses an operational event-loop sampling precision", () => {
    expect(EVENT_LOOP_MONITORING_PRECISION_MS).toBe(100);
  });

  it("uses closed method and status-class sets", () => {
    expect(normalizeMethod("GET")).toBe("GET");
    expect(normalizeMethod("get")).toBe("GET");
    expect(normalizeMethod("TRACE")).toBe("OTHER");
    expect(normalizeStatusClass(201)).toBe("2xx");
    expect(normalizeStatusClass(404)).toBe("4xx");
    expect(normalizeStatusClass(503)).toBe("5xx");
    expect(normalizeStatusClass(0)).toBe("unknown");
  });

  it("accepts only safe route patterns and exact exclusions", () => {
    expect(normalizeRoute("/users/:id")).toBe("/users/:id");
    expect(normalizeRoute("/users/private value")).toBe("<unmatched>");
    expect(normalizeRoute(undefined)).toBe("<unmatched>");
    expect(isExcludedPath("/internal/metrics")).toBe(true);
    expect(isExcludedPath("/health/live")).toBe(true);
    expect(isExcludedPath("/health/ready")).toBe(true);
    expect(isExcludedPath("/health/details")).toBe(true);
    expect(isExcludedPath("/healthcheck")).toBe(false);
  });
});

describe("MetricsService", () => {
  it("accepts only the exact configured bearer token", () => {
    const service = new MetricsService();
    const token = "test-metrics-token";

    expect(service.isAuthorized(`Bearer ${token}`, token)).toBe(true);
    expect(service.isAuthorized(undefined, token)).toBe(false);
    expect(service.isAuthorized(`Basic ${token}`, token)).toBe(false);
    expect(service.isAuthorized(`bearer ${token}`, token)).toBe(false);
    expect(service.isAuthorized(`Bearer ${token} extra`, token)).toBe(false);
    expect(service.isAuthorized("Bearer short", token)).toBe(false);
    expect(service.isAuthorized("Bearer wrong-metrics-token", token)).toBe(
      false,
    );
    expect(service.isAuthorized(`Bearer ${token}`, undefined)).toBe(false);
  });

  it("uses an isolated registry for every service instance", async () => {
    const first = new MetricsService();
    const second = new MetricsService();

    first.startInFlight("GET");
    first.complete(
      { method: "GET", route: "/users/:id", status_class: "2xx" },
      0.01,
    );

    const firstOutput = await first.metrics();
    const secondOutput = await second.metrics();
    expect(firstOutput).toContain("balance_api_http_requests_total");
    expect(firstOutput).toContain('route="/users/:id"');
    expect(secondOutput).not.toContain('route="/users/:id"');
    expect(first.contentType).toContain("text/plain");
  });

  it("never lets metric-library failures escape business execution", () => {
    const service = new MetricsService();
    const unsafeLabels = null as never;

    expect(() => service.startInFlight(unsafeLabels)).not.toThrow();
    expect(() => service.complete(unsafeLabels, 0)).not.toThrow();
  });
});
