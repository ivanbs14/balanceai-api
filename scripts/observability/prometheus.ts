export const PROMQL = {
  traffic:
    'sum(rate(balance_api_http_requests_total{job="balance-api"}[5m]))',
  errorRate:
    'sum(rate(balance_api_http_requests_total{job="balance-api",status_class="5xx"}[5m])) / clamp_min(sum(rate(balance_api_http_requests_total{job="balance-api"}[5m])), 1e-9)',
  httpP95Ms:
    '1000 * histogram_quantile(0.95, sum by (le) (rate(balance_api_http_request_duration_seconds_bucket{job="balance-api"}[5m])))',
  cpuAverageCores:
    'avg_over_time((sum(rate(container_cpu_usage_seconds_total{job="cadvisor",container_label_com_docker_compose_service="api"}[1m])))[10m:15s])',
  rssMedianBytes:
    'quantile_over_time(0.5, process_resident_memory_bytes{job="balance-api"}[10m])',
  activeSeries: 'count({job="balance-api"})',
  normalizedHttpSeries:
    'count(count by (__name__, method, route, status_class) ({job="balance-api"}))',
  tsdbBytes:
    'prometheus_tsdb_storage_blocks_bytes + prometheus_tsdb_wal_storage_size_bytes + prometheus_tsdb_head_chunks_storage_size_bytes',
  availability: 'min(up{job=~"balance-api|cadvisor|postgres"})',
  postgresSaturation:
    'sum(pg_stat_activity_count) / scalar(pg_settings_max_connections)',
  inFlight: 'sum(balance_api_http_requests_in_flight{job="balance-api"})',
} as const;

type PrometheusResponse = {
  status: "success" | "error";
  data?: { result?: Array<{ value?: [number, string] }> };
  errorType?: string;
};

export async function queryPrometheus(
  baseUrl: string,
  query: string,
  fetcher: typeof fetch = fetch,
): Promise<number | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const url = new URL("/api/v1/query", baseUrl);
    url.searchParams.set("query", query);
    const response = await fetcher(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Prometheus HTTP ${response.status}`);
    const body = (await response.json()) as PrometheusResponse;
    if (body.status !== "success")
      throw new Error(`Prometheus query failed: ${body.errorType ?? "unknown"}`);
    const raw = body.data?.result?.[0]?.value?.[1];
    if (raw === undefined) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function collectMetrics(prometheusUrl: string) {
  const entries = await Promise.all(
    Object.entries(PROMQL).map(async ([name, query]) => {
      try {
        return [name, await queryPrometheus(prometheusUrl, query)] as const;
      } catch {
        return [name, null] as const;
      }
    }),
  );
  return Object.fromEntries(entries) as Record<keyof typeof PROMQL, number | null>;
}

export async function findConcreteFixtureLabels(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  const url = new URL("/api/v1/series", baseUrl);
  url.searchParams.append("match[]", '{job="balance-api"}');
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`Prometheus HTTP ${response.status}`);
  const body = (await response.json()) as {
    status: string;
    data?: Array<Record<string, string>>;
  };
  if (body.status !== "success") throw new Error("Prometheus series query failed");
  return (body.data ?? [])
    .flatMap((labels) => Object.values(labels))
    .filter((value) => /synthetic-id-|\/ok\/synthetic/i.test(value));
}
