import { ExecutionContext, InternalServerErrorException } from "@nestjs/common";
import { getObservabilityImports } from "../app.module";
import { MetricsModule } from "../metrics/metrics.module";
import { ObservabilityFixtureController } from "./observability-fixture.controller";
import { ObservabilityFixtureGuard } from "./observability-fixture.guard";
import { ObservabilityFixtureModule } from "./observability-fixture.module";

describe("observability load fixture", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  const context = (key?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          header: (name: string) =>
            name === "x-observability-fixture-key" ? key : undefined,
        }),
      }),
    }) as ExecutionContext;

  it("selects observability modules only for explicit local modes", () => {
    expect(getObservabilityImports({} as NodeJS.ProcessEnv)).toEqual([
      MetricsModule,
    ]);
    expect(
      getObservabilityImports({ METRICS_ENABLED: "false" } as NodeJS.ProcessEnv),
    ).toEqual([]);
    expect(
      getObservabilityImports({
        OBSERVABILITY_FIXTURES_ENABLED: "true",
      } as NodeJS.ProcessEnv),
    ).toEqual([MetricsModule, ObservabilityFixtureModule]);
    expect(
      getObservabilityImports({
        NODE_ENV: "production",
        OBSERVABILITY_FIXTURES_ENABLED: "true",
      } as NodeJS.ProcessEnv),
    ).toEqual([MetricsModule]);
  });

  it("requires the exact local fixture key and returns fixed status classes", async () => {
    process.env.NODE_ENV = "test";
    process.env.OBSERVABILITY_FIXTURES_ENABLED = "true";
    process.env.OBSERVABILITY_FIXTURE_KEY = "fixture-key-with-at-least-32-characters";
    const guard = new ObservabilityFixtureGuard();
    expect(guard.canActivate(context())).toBe(false);
    expect(guard.canActivate(context("wrong"))).toBe(false);
    expect(
      guard.canActivate(context("fixture-key-with-at-least-32-characters")),
    ).toBe(true);

    const controller = new ObservabilityFixtureController();
    const setHeader = jest.fn();
    expect(controller.ok("id-01", { setHeader } as never)).toEqual({
      status: "ok",
      fixture: true,
    });
    expect(setHeader).toHaveBeenCalledWith(
      "x-observability-rss-bytes",
      expect.any(Number),
    );
    expect(controller.clientError()).toEqual({
      status: "fixture_client_error",
    });
    expect(() => controller.serverError()).toThrow(
      InternalServerErrorException,
    );
  });

  it("is unavailable in production even with the correct key", async () => {
    process.env.NODE_ENV = "production";
    process.env.OBSERVABILITY_FIXTURES_ENABLED = "true";
    process.env.OBSERVABILITY_FIXTURE_KEY = "fixture-key-with-at-least-32-characters";
    const guard = new ObservabilityFixtureGuard();
    expect(
      guard.canActivate(context("fixture-key-with-at-least-32-characters")),
    ).toBe(false);
  });
});
