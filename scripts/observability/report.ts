import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { join } from "path";
import { evaluateOverhead, maximumValue, median } from "./statistics";
import { RoundEvidence } from "./types";

const LIMITATION =
  "Local development evidence only; this report is not an SLO or a production capacity claim.";

function finiteMedian(values: Array<number | null>): number | null {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return finite.length === values.length && finite.length ? median(finite) : null;
}

export async function writeEvidence(
  outputDir: string,
  evidence: RoundEvidence,
  fileName?: string,
): Promise<string> {
  await mkdir(outputDir, { recursive: true });
  const file = join(
    outputDir,
    fileName ?? `round-${evidence.mode}-${evidence.round}.json`,
  );
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(evidence, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, file);
  return file;
}

type CardinalityEvidence = {
  oneId: number | null;
  twentyIds: number | null;
  activeSeries: number | null;
  delta: number | null;
  concreteLabelsFound: number;
  verdict: string;
};

export function renderReport(
  rounds: RoundEvidence[],
  baseline?: RoundEvidence,
  cardinality?: CardinalityEvidence,
): string {
  if (rounds.length !== 6) throw new Error("Exactly six rounds are required");
  const identities = new Set(
    rounds.map((round) =>
      [round.revision, round.environmentId, round.databaseId].join("|"),
    ),
  );
  if (identities.size !== 1) throw new Error("Rounds are not comparable");
  for (const mode of ["disabled", "enabled"] as const) {
    const numbers = rounds
      .filter((round) => round.mode === mode)
      .map((round) => round.round)
      .sort();
    if (numbers.join(",") !== "1,2,3")
      throw new Error(`Missing or duplicate ${mode} rounds`);
  }

  const group = (mode: "enabled" | "disabled") =>
    rounds.filter((round) => round.mode === mode);
  const summarize = (items: RoundEvidence[]) => ({
    p95Ms: finiteMedian(items.map((item) => item.metrics.httpP95Ms)),
    cpu: finiteMedian(items.map((item) => item.metrics.cpuAverageCores)),
    rssBytes: finiteMedian(items.map((item) => item.metrics.rssMedianBytes)),
    errorRate: finiteMedian(items.map((item) => item.metrics.functionalErrorRate)),
    activeSeries: finiteMedian(items.map((item) => item.metrics.activeSeries)),
    tsdbEndBytes: finiteMedian(
      items.map((item) => item.metrics.tsdbEndBytes),
    ),
    tsdbProjectedSevenDayBytes: finiteMedian(
      items.map((item) => item.metrics.tsdbProjectedSevenDayBytes),
    ),
  });
  const before = summarize(group("disabled"));
  const after = summarize(group("enabled"));
  const overhead = evaluateOverhead(before, after);
  const p95Relative =
    before.p95Ms === null || after.p95Ms === null
      ? null
      : (after.p95Ms - before.p95Ms) / before.p95Ms;
  const p95Absolute =
    before.p95Ms === null || after.p95Ms === null
      ? null
      : after.p95Ms - before.p95Ms;
  const cpuRelative =
    before.cpu === null || after.cpu === null
      ? null
      : (after.cpu - before.cpu) / before.cpu;
  const rssAbsolute =
    before.rssBytes === null || after.rssBytes === null
      ? null
      : after.rssBytes - before.rssBytes;
  const seriesVerdict = maximumValue(after.activeSeries, 5_000);
  const tsdbCurrentVerdict = maximumValue(after.tsdbEndBytes, 1024 ** 3);
  const tsdbProjectionVerdict = maximumValue(
    after.tsdbProjectedSevenDayBytes,
    1024 ** 3,
  );
  const verdicts = [
    ...Object.values(overhead),
    seriesVerdict,
    tsdbCurrentVerdict,
    tsdbProjectionVerdict,
  ];
  const overall = verdicts.includes("fail")
    ? "fail"
    : verdicts.includes("inconclusive")
      ? "inconclusive"
      : "pass";
  const number = (value: number | null, unit = "") =>
    value === null ? "No data" : `${value.toPrecision(8)}${unit}`;

  return `# TECH-035 — Local observability baseline\n\n` +
    `- Result: **${overall}**\n` +
    `- Revision: \`${rounds[0].revision}\`\n` +
    `- Environment: \`${rounds[0].environmentId}\`\n` +
    `- Database: \`${rounds[0].databaseId}\`\n\n` +
    `## Median comparison (three rounds)\n\n` +
    `| Metric | Disabled | Enabled | Verdict |\n|---|---:|---:|---|\n` +
    `| HTTP p95 | ${number(before.p95Ms, " ms")} | ${number(after.p95Ms, " ms")} | relative ${overhead.p95Relative}; absolute ${overhead.p95Absolute} |\n` +
    `| API container CPU | ${number(before.cpu)} | ${number(after.cpu)} | ${overhead.cpuRelative} |\n` +
    `| Node RSS median | ${number(before.rssBytes, " bytes")} | ${number(after.rssBytes, " bytes")} | ${overhead.rssAbsolute} |\n` +
    `| Functional error rate | ${number(before.errorRate)} | ${number(after.errorRate)} | ${overhead.errorRate} |\n` +
    `| API active series | n/a | ${number(after.activeSeries)} | ${seriesVerdict} |\n` +
    `| TSDB current size | n/a | ${number(after.tsdbEndBytes, " bytes")} | ${tsdbCurrentVerdict} |\n` +
    `| TSDB projected seven-day size | n/a | ${number(after.tsdbProjectedSevenDayBytes, " bytes")} | ${tsdbProjectionVerdict} |\n\n` +
    `## Exact overhead deltas\n\n` +
    `- HTTP p95 relative: ${number(p95Relative === null ? null : p95Relative * 100, "%")} (maximum 5%; ${overhead.p95Relative}).\n` +
    `- HTTP p95 absolute: ${number(p95Absolute, " ms")} (maximum 5 ms; ${overhead.p95Absolute}).\n` +
    `- Container CPU relative: ${number(cpuRelative === null ? null : cpuRelative * 100, "%")} (maximum 5%; ${overhead.cpuRelative}).\n` +
    `- Node RSS absolute: ${number(rssAbsolute, " bytes")} (maximum 52428800 bytes; ${overhead.rssAbsolute}).\n` +
    `- Functional error-rate increase: ${number(before.errorRate === null || after.errorRate === null ? null : after.errorRate - before.errorRate)} (maximum 0; ${overhead.errorRate}).\n\n` +
    (baseline
      ? `## Standalone 15-minute baseline\n\n` +
        `- Measured duration: ${baseline.measurement.elapsedSeconds.toFixed(6)} seconds.\n` +
        `- Volume: ${baseline.measurement.requests} requests at ${baseline.measurement.effectiveRate.toFixed(6)} req/s.\n` +
        `- Status mix: ${baseline.measurement.statusCounts["2xx"]} 2xx, ${baseline.measurement.statusCounts["4xx"]} 4xx, ${baseline.measurement.statusCounts["5xx"]} 5xx, ${baseline.measurement.statusCounts.transport} transport errors.\n` +
        `- HTTP p95: ${number(baseline.metrics.httpP95Ms, " ms")}; container CPU: ${number(baseline.metrics.cpuAverageCores)} cores; Node RSS: ${number(baseline.metrics.rssMedianBytes, " bytes")}; functional error rate: ${number(baseline.metrics.functionalErrorRate)}.\n` +
        `- Active API series: ${number(baseline.metrics.activeSeries)}; TSDB: ${number(baseline.metrics.tsdbStartBytes, " bytes")} → ${number(baseline.metrics.tsdbEndBytes, " bytes")}; seven-day projection: ${number(baseline.metrics.tsdbProjectedSevenDayBytes, " bytes")}.\n\n`
      : "") +
    (cardinality
      ? `## Cardinality\n\n` +
        `- Normalized series after one ID: ${number(cardinality.oneId)}.\n` +
        `- Normalized series after twenty IDs: ${number(cardinality.twentyIds)}.\n` +
        `- Delta: ${number(cardinality.delta)}; concrete fixture labels found: ${cardinality.concreteLabelsFound}; active API series: ${number(cardinality.activeSeries)}.\n` +
        `- Verdict: **${cardinality.verdict}**.\n\n`
      : "") +
    `## Rounds\n\n` +
    rounds
      .sort((a, b) => a.mode.localeCompare(b.mode) || a.round - b.round)
      .map(
        (round) =>
          `- ${round.mode} ${round.round}: ${round.measurement.requests} requests in ${round.measurement.elapsedSeconds.toFixed(3)} s (${round.measurement.effectiveRate.toFixed(3)} req/s), p95 ${round.measurement.p95Ms.toFixed(3)} ms.`,
      )
      .join("\n") +
    `\n\n## PromQL\n\n` +
    Object.entries(rounds[0].queries)
      .map(([name, query]) => `- ${name}: \`${query}\``)
      .join("\n") +
    `\n\n## Limitations\n\n- ${LIMITATION}\n- Missing metrics are reported as No data and make the affected criterion inconclusive.\n`;
}

export async function generateReport(outputDir: string): Promise<string> {
  const rounds: RoundEvidence[] = [];
  for (const mode of ["disabled", "enabled"] as const) {
    for (const round of [1, 2, 3] as const) {
      const raw = await readFile(join(outputDir, `round-${mode}-${round}.json`), "utf8");
      rounds.push(JSON.parse(raw) as RoundEvidence);
    }
  }
  const baseline = JSON.parse(
    await readFile(join(outputDir, "baseline.json"), "utf8"),
  ) as RoundEvidence;
  const cardinality = JSON.parse(
    await readFile(join(outputDir, "cardinality.json"), "utf8"),
  ) as CardinalityEvidence;
  const markdown = renderReport(rounds, baseline, cardinality);
  const destination = join(outputDir, "TECH-035-results.md");
  await writeFile(destination, markdown, { mode: 0o600 });
  return destination;
}
