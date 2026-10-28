import { mkdir, readFile, writeFile } from "fs/promises";
import { join } from "path";
import { parseConfig } from "./config";
import { runPhase } from "./load-runner";
import {
  collectMetrics,
  findConcreteFixtureLabels,
  PROMQL,
  queryPrometheus,
} from "./prometheus";
import { generateReport, writeEvidence } from "./report";
import { RoundEvidence } from "./types";

async function fixtureKey(): Promise<string> {
  const value =
    process.env.OBSERVABILITY_FIXTURE_KEY ??
    (await readFile("/run/secrets/observability_fixture_key", "utf8").catch(
      () => "",
    ));
  if (value.trim().length < 32)
    throw new Error("A local observability fixture key of at least 32 characters is required");
  return value.trim();
}

async function runCardinality(
  baseUrl: string,
  prometheusUrl: string,
  key: string,
  scrapeIntervalSeconds: number,
) {
  const request = (id: number) =>
    fetch(`${baseUrl}/internal/test/observability/ok/synthetic-id-${String(id).padStart(2, "0")}`, {
      headers: { "x-observability-fixture-key": key },
    });
  for (let index = 0; index < 100; index += 1) await request(1);
  await new Promise((resolve) => setTimeout(resolve, scrapeIntervalSeconds * 2_000));
  const oneId = await queryPrometheus(prometheusUrl, PROMQL.normalizedHttpSeries);
  for (let index = 0; index < 100; index += 1) await request((index % 20) + 1);
  await new Promise((resolve) => setTimeout(resolve, scrapeIntervalSeconds * 2_000));
  const twentyIds = await queryPrometheus(prometheusUrl, PROMQL.normalizedHttpSeries);
  const activeSeries = await queryPrometheus(prometheusUrl, PROMQL.activeSeries);
  const concreteLabels = await findConcreteFixtureLabels(prometheusUrl);
  return {
    oneId,
    twentyIds,
    activeSeries,
    delta: oneId === null || twentyIds === null ? null : twentyIds - oneId,
    concreteLabelsFound: concreteLabels.length,
    verdict:
      oneId !== null &&
      twentyIds !== null &&
      twentyIds === oneId &&
      activeSeries !== null &&
      activeSeries < 5_000 &&
      concreteLabels.length === 0
        ? "pass"
        : "fail",
  };
}

async function main() {
  const config = parseConfig(process.argv.slice(2));
  if (config.command === "report") {
    console.log(await generateReport(config.outputDir));
    return;
  }
  const key = await fixtureKey();
  if (config.command === "cardinality") {
    const result = await runCardinality(
      config.baseUrl,
      config.prometheusUrl,
      key,
      config.scrapeIntervalSeconds,
    );
    await mkdir(config.outputDir, { recursive: true });
    const destination = join(config.outputDir, "cardinality.json");
    await writeFile(destination, `${JSON.stringify(result, null, 2)}\n`, {
      mode: 0o600,
    });
    console.log(destination);
    return;
  }

  const before = await collectMetrics(config.prometheusUrl);
  await runPhase({
    baseUrl: config.baseUrl,
    durationSeconds: config.warmupSeconds,
    rate: config.rate,
    concurrency: config.concurrency,
    fixtureKey: key,
  });
  const measurement = await runPhase({
    baseUrl: config.baseUrl,
    durationSeconds: config.durationSeconds,
    rate: config.rate,
    concurrency: config.concurrency,
    fixtureKey: key,
  });
  const collected = await collectMetrics(config.prometheusUrl);
  const tsdbProjectedSevenDayBytes =
    before.tsdbBytes === null || collected.tsdbBytes === null
      ? null
      : collected.tsdbBytes +
        Math.max(0, collected.tsdbBytes - before.tsdbBytes) *
          (604_800 / (config.warmupSeconds + config.durationSeconds));
  const evidence: RoundEvidence = {
    schemaVersion: 1,
    mode: config.mode ?? "enabled",
    round: config.round ?? 1,
    revision: config.revision,
    environmentId: config.environmentId,
    databaseId: config.databaseId,
    generatedAt: new Date().toISOString(),
    config: {
      warmupSeconds: config.warmupSeconds,
      durationSeconds: config.durationSeconds,
      rate: config.rate,
      concurrency: config.concurrency,
    },
    measurement,
    metrics: {
      httpP95Ms: measurement.p95Ms,
      cpuAverageCores:
        measurement.cpuAverageCores ?? collected.cpuAverageCores,
      rssMedianBytes: measurement.rssMedianBytes ?? collected.rssMedianBytes,
      functionalErrorRate: measurement.functionalErrorRate,
      activeSeries: collected.activeSeries,
      tsdbStartBytes: before.tsdbBytes,
      tsdbEndBytes: collected.tsdbBytes,
      tsdbProjectedSevenDayBytes,
    },
    queries: PROMQL,
    limitations: [
      "Local development evidence only; not an SLO or production capacity claim.",
    ],
  };
  console.log(
    await writeEvidence(
      config.outputDir,
      evidence,
      config.command === "baseline" ? "baseline.json" : undefined,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Observability runner failed");
  process.exitCode = 1;
});
