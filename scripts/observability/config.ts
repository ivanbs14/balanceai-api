export type RunnerConfig = {
  command: "baseline" | "round" | "cardinality" | "report";
  baseUrl: string;
  prometheusUrl: string;
  warmupSeconds: number;
  durationSeconds: number;
  rate: number;
  concurrency: number;
  outputDir: string;
  mode?: "enabled" | "disabled";
  round?: 1 | 2 | 3;
  revision: string;
  environmentId: string;
  databaseId: string;
  scrapeIntervalSeconds: number;
};

function argsToMap(args: string[]): Map<string, string | true> {
  const parsed = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (!value.startsWith("--")) continue;
    const next = args[index + 1];
    if (next && !next.startsWith("--")) {
      parsed.set(value, next);
      index += 1;
    } else parsed.set(value, true);
  }
  return parsed;
}

function positiveNumber(
  args: Map<string, string | true>,
  name: string,
  fallback: number,
): number {
  const raw = args.get(name);
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0)
    throw new Error(`Invalid ${name}`);
  return value;
}

function safeUrl(raw: string, name: string): string {
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    throw new Error(`Invalid ${name}`);
  const local = ["localhost", "127.0.0.1", "::1", "api", "prometheus"].includes(
    url.hostname,
  );
  const allowed = (process.env.OBSERVABILITY_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (!local && !allowed.includes(url.hostname))
    throw new Error(`${name} must target an explicitly allowed local host`);
  if (/prod|production|staging/i.test(url.hostname))
    throw new Error(`${name} looks like a shared environment`);
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

function safeIdentity(value: string, name: string): string {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(value))
    throw new Error(`${name} must use only letters, digits, dot, underscore, or hyphen`);
  return value;
}

export function parseConfig(argv: string[]): RunnerConfig {
  const command = argv[0] as RunnerConfig["command"];
  if (!["baseline", "round", "cardinality", "report"].includes(command))
    throw new Error("Command must be baseline, round, cardinality, or report");
  const args = argsToMap(argv.slice(1));
  if (
    args.get("--confirm-isolated-database") !== true ||
    args.get("--confirm-fictitious-account") !== true
  ) {
    throw new Error(
      "Both --confirm-isolated-database and --confirm-fictitious-account are required",
    );
  }
  for (const key of args.keys()) {
    if (/token|secret|password|cookie|key/i.test(key))
      throw new Error("Secrets must not be passed as command arguments");
  }
  const mode = args.get("--mode");
  const round = Number(args.get("--round"));
  if (command === "round" && !["enabled", "disabled"].includes(String(mode)))
    throw new Error("--mode must be enabled or disabled");
  if (command === "round" && ![1, 2, 3].includes(round))
    throw new Error("--round must be 1, 2, or 3");
  return {
    command,
    baseUrl: safeUrl(String(args.get("--url") ?? "http://localhost:4000"), "--url"),
    prometheusUrl: safeUrl(
      String(args.get("--prometheus-url") ?? "http://prometheus:9090"),
      "--prometheus-url",
    ),
    warmupSeconds: positiveNumber(args, "--warmup", 120),
    durationSeconds: positiveNumber(
      args,
      "--duration",
      command === "round" ? 600 : 900,
    ),
    rate: positiveNumber(args, "--rate", 20),
    concurrency: Math.floor(positiveNumber(args, "--concurrency", 10)),
    outputDir: String(args.get("--output") ?? "/observability/baselines"),
    mode: command === "round" ? (mode as "enabled" | "disabled") : undefined,
    round: command === "round" ? (round as 1 | 2 | 3) : undefined,
    revision: safeIdentity(
      String(args.get("--revision") ?? process.env.GIT_REVISION ?? "unknown"),
      "--revision",
    ),
    environmentId: safeIdentity(
      String(args.get("--environment-id") ?? "local-isolated"),
      "--environment-id",
    ),
    databaseId: safeIdentity(
      String(args.get("--database-id") ?? "local-isolated"),
      "--database-id",
    ),
    scrapeIntervalSeconds: positiveNumber(args, "--scrape-interval", 15),
  };
}
