import { Verdict } from "./types";

export function quantile(values: number[], probability: number): number {
  if (!values.length || values.some((value) => !Number.isFinite(value)))
    return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position);
  const fraction = position - lower;
  return sorted[lower] + (sorted[lower + 1] - sorted[lower] || 0) * fraction;
}

export function median(values: number[]): number {
  return quantile(values, 0.5);
}

export function relativeIncrease(before: number, after: number): number {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0)
    return Number.NaN;
  return (after - before) / before;
}

export function maximumIncrease(
  before: number | null,
  after: number | null,
  maximum: number,
  relative: boolean,
): Verdict {
  if (before === null || after === null) return "inconclusive";
  const delta = relative ? relativeIncrease(before, after) : after - before;
  if (!Number.isFinite(delta)) return "inconclusive";
  return delta <= maximum + Number.EPSILON * Math.max(1, Math.abs(delta), Math.abs(maximum)) * 8
    ? "pass"
    : "fail";
}

export function maximumValue(
  value: number | null,
  maximumExclusive: number,
): Verdict {
  if (value === null || !Number.isFinite(value)) return "inconclusive";
  return value < maximumExclusive ? "pass" : "fail";
}

export function evaluateOverhead(before: {
  p95Ms: number | null;
  cpu: number | null;
  rssBytes: number | null;
  errorRate: number | null;
}, after: {
  p95Ms: number | null;
  cpu: number | null;
  rssBytes: number | null;
  errorRate: number | null;
}) {
  return {
    p95Relative: maximumIncrease(before.p95Ms, after.p95Ms, 0.05, true),
    p95Absolute: maximumIncrease(before.p95Ms, after.p95Ms, 5, false),
    cpuRelative: maximumIncrease(before.cpu, after.cpu, 0.05, true),
    rssAbsolute: maximumIncrease(
      before.rssBytes,
      after.rssBytes,
      50 * 1024 * 1024,
      false,
    ),
    errorRate: maximumIncrease(before.errorRate, after.errorRate, 0, false),
  };
}
