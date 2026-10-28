export const HTTP_DURATION_BUCKETS = [
  0.005,
  0.01,
  0.025,
  0.05,
  0.1,
  0.25,
  0.5,
  1,
  2.5,
  5,
] as const;

export const EVENT_LOOP_MONITORING_PRECISION_MS = 100;

export const UNMATCHED_ROUTE = "<unmatched>";
export const REQUEST_METRICS_STATE = Symbol("balance.requestMetricsState");

const HTTP_METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);

const EXCLUDED_PATHS = new Set([
  "/internal/metrics",
]);

export type RequestMetricsState = {
  method: string;
  route: string;
  startedAt: number;
  finalized: boolean;
  excluded: boolean;
};

export function normalizeMethod(method: string): string {
  const normalized = method.toUpperCase();
  return HTTP_METHODS.has(normalized) ? normalized : "OTHER";
}

export function normalizeStatusClass(statusCode: number): string {
  if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599)
    return "unknown";
  return `${Math.floor(statusCode / 100)}xx`;
}

export function normalizeRoute(route: unknown): string {
  return typeof route === "string" && /^\/[a-zA-Z0-9_:/.-]*$/.test(route)
    ? route
    : UNMATCHED_ROUTE;
}

export function isExcludedPath(path: string): boolean {
  return EXCLUDED_PATHS.has(path) || path.startsWith("/health/");
}
