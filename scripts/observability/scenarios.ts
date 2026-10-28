import { Scenario } from "./types";

export const FIXTURE_IDS = Array.from(
  { length: 20 },
  (_, index) => `synthetic-id-${String(index + 1).padStart(2, "0")}`,
);

export function scenarioAt(index: number): Scenario {
  const position = ((index % 20) + 20) % 20;
  if (position >= 16 && position <= 18) {
    return {
      kind: "4xx",
      path: "/internal/test/observability/client-error",
      expectedStatus: 400,
    };
  }
  if (position === 19) {
    return {
      kind: "5xx",
      path: "/internal/test/observability/server-error",
      expectedStatus: 500,
    };
  }
  return {
    kind: "2xx",
    path: `/internal/test/observability/ok/${FIXTURE_IDS[(Math.floor(index / 20) * 16 + position) % FIXTURE_IDS.length]}`,
    expectedStatus: 200,
  };
}

export function scenarioCycle(): Scenario[] {
  return Array.from({ length: 20 }, (_, index) => scenarioAt(index));
}
