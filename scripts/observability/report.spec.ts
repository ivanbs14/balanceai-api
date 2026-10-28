import { renderReport } from "./report";
import { RoundEvidence } from "./types";

function evidence(mode: "enabled" | "disabled", round: 1 | 2 | 3): RoundEvidence {
  return {
    schemaVersion: 1,
    mode,
    round,
    revision: "abc123",
    environmentId: "local-isolated",
    databaseId: "local-isolated",
    generatedAt: "2026-10-28T12:00:00.000Z",
    config: { warmupSeconds: 120, durationSeconds: 600, rate: 20, concurrency: 10 },
    measurement: {
      startedAt: "2026-10-28T12:00:00.000Z",
      endedAt: "2026-10-28T12:10:00.000Z",
      elapsedSeconds: 600,
      requests: 12000,
      effectiveRate: 20,
      statusCounts: { "2xx": 9600, "4xx": 1800, "5xx": 600, transport: 0 },
      latenciesMs: [],
      p95Ms: mode === "enabled" ? 101 : 100,
      functionalErrorRate: 0,
      cpuAverageCores: mode === "enabled" ? 1.01 : 1,
      rssMedianBytes: mode === "enabled" ? 110 : 100,
    },
    metrics: {
      httpP95Ms: mode === "enabled" ? 101 : 100,
      cpuAverageCores: mode === "enabled" ? 1.01 : 1,
      rssMedianBytes: mode === "enabled" ? 110 : 100,
      functionalErrorRate: 0,
      activeSeries: mode === "enabled" ? 300 : null,
      tsdbStartBytes: 1000,
      tsdbEndBytes: 1024,
      tsdbProjectedSevenDayBytes: 2048,
    },
    queries: { p95: "safe_query" },
    limitations: [],
  };
}

describe("observability report", () => {
  it("renders six comparable rounds and local-only limitations", () => {
    const rounds = (["disabled", "enabled"] as const).flatMap((mode) =>
      ([1, 2, 3] as const).map((round) => evidence(mode, round)),
    );
    const report = renderReport(rounds);
    expect(report).toContain("Result: **pass**");
    expect(report).toContain("not an SLO or a production capacity claim");
    expect(report).toContain("safe_query");
  });

  it("rejects incomplete or incomparable evidence", () => {
    expect(() => renderReport([])).toThrow("six rounds");
    const rounds = (["disabled", "enabled"] as const).flatMap((mode) =>
      ([1, 2, 3] as const).map((round) => evidence(mode, round)),
    );
    rounds[5].databaseId = "different";
    expect(() => renderReport(rounds)).toThrow("not comparable");
  });
});
