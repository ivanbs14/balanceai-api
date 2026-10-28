import { scenarioAt } from "./scenarios";
import { PhaseResult, ScenarioKind } from "./types";
import { median, quantile } from "./statistics";
import { readFile } from "fs/promises";

type RunOptions = {
  baseUrl: string;
  durationSeconds: number;
  rate: number;
  concurrency: number;
  fixtureKey: string;
  fetcher?: typeof fetch;
  cpuReader?: () => Promise<number | null>;
};

async function readContainerCpuMicros(): Promise<number | null> {
  try {
    const cpuStat = await readFile("/sys/fs/cgroup/cpu.stat", "utf8");
    const match = /^usage_usec\s+(\d+)$/m.exec(cpuStat);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

export async function runPhase(options: RunOptions): Promise<PhaseResult> {
  const fetcher = options.fetcher ?? fetch;
  const cpuReader = options.cpuReader ?? readContainerCpuMicros;
  const cpuAtStart = await cpuReader();
  const started = performance.now();
  const startedAt = new Date().toISOString();
  const deadline = started + options.durationSeconds * 1_000;
  const interval = 1_000 / options.rate;
  const latenciesMs: number[] = [];
  const rssSamples: number[] = [];
  const statusCounts: Record<ScenarioKind | "transport", number> = {
    "2xx": 0,
    "4xx": 0,
    "5xx": 0,
    transport: 0,
  };
  const active = new Set<Promise<void>>();
  let index = 0;

  let unexpectedStatuses = 0;
  while (performance.now() < deadline || index % 20 !== 0) {
    const scheduledAt = started + index * interval;
    const wait = scheduledAt - performance.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (performance.now() >= deadline && index % 20 === 0) break;
    if (active.size >= options.concurrency) await Promise.race(active);

    const scenario = scenarioAt(index);
    const pending = (async () => {
      const requestStarted = performance.now();
      try {
        const response = await fetcher(`${options.baseUrl}${scenario.path}`, {
          headers: { "x-observability-fixture-key": options.fixtureKey },
        });
        latenciesMs.push(performance.now() - requestStarted);
        const rss = Number(response.headers.get("x-observability-rss-bytes"));
        if (Number.isFinite(rss) && rss > 0) rssSamples.push(rss);
        if (response.status !== scenario.expectedStatus) unexpectedStatuses += 1;
        const kind = `${Math.floor(response.status / 100)}xx` as ScenarioKind;
        if (kind in statusCounts) statusCounts[kind] += 1;
        else statusCounts.transport += 1;
      } catch {
        statusCounts.transport += 1;
      }
    })();
    active.add(pending);
    void pending.finally(() => active.delete(pending));
    index += 1;
  }
  await Promise.all(active);
  const ended = performance.now();
  const cpuAtEnd = await cpuReader();
  const elapsedSeconds = (ended - started) / 1_000;
  const requests = Object.values(statusCounts).reduce((sum, value) => sum + value, 0);
  const cpuAverageCores =
    cpuAtStart !== null && cpuAtEnd !== null && ended > started
      ? ((cpuAtEnd - cpuAtStart) / 1_000) / (ended - started)
      : null;
  return {
    startedAt,
    endedAt: new Date().toISOString(),
    elapsedSeconds,
    requests,
    effectiveRate: requests / elapsedSeconds,
    statusCounts,
    latenciesMs,
    p95Ms: quantile(latenciesMs, 0.95),
    functionalErrorRate: requests
      ? (statusCounts.transport + unexpectedStatuses) / requests
      : 1,
    cpuAverageCores,
    rssMedianBytes: rssSamples.length ? median(rssSamples) : null,
  };
}
