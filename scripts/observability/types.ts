export type ScenarioKind = "2xx" | "4xx" | "5xx";

export type Scenario = {
  kind: ScenarioKind;
  path: string;
  expectedStatus: number;
};

export type PhaseResult = {
  startedAt: string;
  endedAt: string;
  elapsedSeconds: number;
  requests: number;
  effectiveRate: number;
  statusCounts: Record<ScenarioKind | "transport", number>;
  latenciesMs: number[];
  p95Ms: number;
  functionalErrorRate: number;
  cpuAverageCores: number | null;
  rssMedianBytes: number | null;
};

export type RoundMetrics = {
  httpP95Ms: number | null;
  cpuAverageCores: number | null;
  rssMedianBytes: number | null;
  functionalErrorRate: number;
  activeSeries: number | null;
  tsdbStartBytes: number | null;
  tsdbEndBytes: number | null;
  tsdbProjectedSevenDayBytes: number | null;
};

export type RoundEvidence = {
  schemaVersion: 1;
  mode: "enabled" | "disabled";
  round: 1 | 2 | 3;
  revision: string;
  environmentId: string;
  databaseId: string;
  generatedAt: string;
  config: {
    warmupSeconds: number;
    durationSeconds: number;
    rate: number;
    concurrency: number;
  };
  measurement: PhaseResult;
  metrics: RoundMetrics;
  queries: Record<string, string>;
  limitations: string[];
};

export type Verdict = "pass" | "fail" | "inconclusive";
