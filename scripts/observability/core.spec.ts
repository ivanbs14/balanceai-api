import { parseConfig } from "./config";
import { scenarioCycle, scenarioAt } from "./scenarios";
import {
  evaluateOverhead,
  maximumValue,
  median,
  quantile,
} from "./statistics";
import { runPhase } from "./load-runner";

describe("observability baseline core", () => {
  it("builds an exact deterministic 80/15/5 cycle and rotates 20 ids", () => {
    const cycle = scenarioCycle();
    expect(cycle.filter((item) => item.kind === "2xx")).toHaveLength(16);
    expect(cycle.filter((item) => item.kind === "4xx")).toHaveLength(3);
    expect(cycle.filter((item) => item.kind === "5xx")).toHaveLength(1);
    const ids = Array.from({ length: 40 }, (_, index) => scenarioAt(index).path)
      .filter((path) => path.includes("/ok/"));
    expect(new Set(ids).size).toBe(20);
    expect(scenarioCycle()).toEqual(cycle);
  });

  it("computes quantiles, medians, and exact budget boundaries", () => {
    expect(quantile([1, 2, 3, 4, 5], 0.95)).toBeCloseTo(4.8);
    expect(median([3, 1, 2])).toBe(2);
    expect(
      evaluateOverhead(
        { p95Ms: 100, cpu: 2, rssBytes: 100, errorRate: 0 },
        {
          p95Ms: 105,
          cpu: 2.1,
          rssBytes: 50 * 1024 * 1024 + 100,
          errorRate: 0,
        },
      ),
    ).toEqual({
      p95Relative: "pass",
      p95Absolute: "pass",
      cpuRelative: "pass",
      rssAbsolute: "pass",
      errorRate: "pass",
    });
    expect(maximumValue(4999, 5000)).toBe("pass");
    expect(maximumValue(5000, 5000)).toBe("fail");
  });

  it("rejects unsafe or incomplete execution configuration", () => {
    expect(() => parseConfig(["round"])).toThrow("confirm-isolated");
    const confirmations = [
      "--confirm-isolated-database",
      "--confirm-fictitious-account",
    ];
    expect(() =>
      parseConfig([
        "round",
        ...confirmations,
        "--mode",
        "enabled",
        "--round",
        "1",
        "--url",
        "https://production.example.com",
      ]),
    ).toThrow("allowed local host");
    expect(() =>
      parseConfig(["round", ...confirmations, "--mode", "enabled", "--round", "1", "--token", "secret"]),
    ).toThrow("Secrets");
    const config = parseConfig([
      "round",
      ...confirmations,
      "--mode",
      "enabled",
      "--round",
      "1",
    ]);
    expect(config).toMatchObject({
      warmupSeconds: 120,
      durationSeconds: 600,
      rate: 20,
      concurrency: 10,
      mode: "enabled",
      round: 1,
    });
  });

  it("completes deterministic cycles and measures cgroup CPU and process RSS", async () => {
    let cpu = 1_000;
    const result = await runPhase({
      baseUrl: "http://localhost:4000",
      durationSeconds: 0.021,
      rate: 1_000,
      concurrency: 10,
      fixtureKey: "fixture-key-with-at-least-32-characters",
      cpuReader: async () => {
        cpu += 1_000;
        return cpu;
      },
      fetcher: async (input) => {
        const url = String(input);
        const status = url.endsWith("server-error")
          ? 500
          : url.endsWith("client-error")
            ? 400
            : 200;
        return new Response("", {
          status,
          headers: { "x-observability-rss-bytes": "104857600" },
        });
      },
    });
    expect(result.requests % 20).toBe(0);
    expect(result.statusCounts["2xx"] / result.requests).toBe(0.8);
    expect(result.statusCounts["4xx"] / result.requests).toBe(0.15);
    expect(result.statusCounts["5xx"] / result.requests).toBe(0.05);
    expect(result.functionalErrorRate).toBe(0);
    expect(result.cpuAverageCores).toBeGreaterThan(0);
    expect(result.rssMedianBytes).toBe(104857600);
  });
});
