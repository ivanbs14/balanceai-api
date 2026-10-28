import { EventEmitter } from "events";
import { CallHandler, ExecutionContext } from "@nestjs/common";
import { Response } from "express";
import { of } from "rxjs";
import {
  REQUEST_METRICS_STATE,
  RequestMetricsState,
} from "./metrics.constants";
import { MetricsInterceptor } from "./metrics.interceptor";
import { MetricsMiddleware, MetricsRequest } from "./metrics.middleware";
import { MetricsService } from "./metrics.service";

type MetricsDouble = Pick<
  MetricsService,
  "startInFlight" | "moveInFlight" | "complete"
>;

function metricsDouble(): jest.Mocked<MetricsDouble> {
  return {
    startInFlight: jest.fn(),
    moveInFlight: jest.fn(),
    complete: jest.fn(),
  };
}

function requestDouble(
  path = "/users/concrete-id",
  method = "GET",
): MetricsRequest {
  return { path, method } as MetricsRequest;
}

function responseDouble(statusCode = 200): Response & EventEmitter {
  const response = new EventEmitter() as Response & EventEmitter;
  Object.assign(response, { statusCode });
  return response;
}

function runMiddleware(
  metrics: jest.Mocked<MetricsDouble>,
  request: MetricsRequest,
  response: Response,
) {
  const middleware = new MetricsMiddleware(
    metrics as unknown as MetricsService,
  );
  const next = jest.fn();
  middleware.use(request, response, next);
  expect(next).toHaveBeenCalledTimes(1);
}

function contextFor(request: MetricsRequest): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

describe("MetricsMiddleware", () => {
  it("starts provisionally and completes a finished request once", () => {
    const metrics = metricsDouble();
    const request = requestDouble();
    const response = responseDouble(201);

    runMiddleware(metrics, request, response);

    expect(metrics.startInFlight).toHaveBeenCalledWith({
      method: "GET",
      route: "<unmatched>",
    });
    response.emit("finish");
    response.emit("close");

    expect(metrics.complete).toHaveBeenCalledTimes(1);
    expect(metrics.complete).toHaveBeenCalledWith(
      {
        method: "GET",
        route: "<unmatched>",
        status_class: "2xx",
      },
      expect.any(Number),
    );
    expect(metrics.complete.mock.calls[0][1]).toBeGreaterThanOrEqual(0);
  });

  it("finalizes a prematurely closed request", () => {
    const metrics = metricsDouble();
    const request = requestDouble();
    const response = responseDouble(503);

    runMiddleware(metrics, request, response);
    response.emit("close");

    expect(metrics.complete).toHaveBeenCalledTimes(1);
    expect(metrics.complete).toHaveBeenCalledWith(
      expect.objectContaining({ status_class: "5xx" }),
      expect.any(Number),
    );
  });

  it("promotes a resolved guard route during finalization", () => {
    const metrics = metricsDouble();
    const request = requestDouble();
    const response = responseDouble(401);

    runMiddleware(metrics, request, response);
    request.route = { path: "/users/:id", stack: [], methods: {} };
    response.emit("finish");

    expect(metrics.moveInFlight).toHaveBeenCalledWith(
      "GET",
      "<unmatched>",
      "/users/:id",
    );
    expect(metrics.complete).toHaveBeenCalledWith(
      {
        method: "GET",
        route: "/users/:id",
        status_class: "4xx",
      },
      expect.any(Number),
    );
  });

  it("does not increment when listener registration fails", () => {
    const metrics = metricsDouble();
    const request = requestDouble();
    const response = responseDouble();
    jest.spyOn(response, "once").mockImplementation(() => {
      throw new Error("listener registration failed");
    });

    expect(() => runMiddleware(metrics, request, response)).not.toThrow();
    expect(metrics.startInFlight).not.toHaveBeenCalled();
  });

  it.each(["/internal/metrics", "/health/live", "/health/ready"])(
    "excludes %s from all HTTP metrics",
    (path) => {
      const metrics = metricsDouble();
      const request = requestDouble(path);
      const response = responseDouble();

      runMiddleware(metrics, request, response);
      response.emit("finish");

      expect(metrics.startInFlight).not.toHaveBeenCalled();
      expect(metrics.complete).not.toHaveBeenCalled();
      expect(request[REQUEST_METRICS_STATE]?.excluded).toBe(true);
    },
  );

  it("never lets metric failures interrupt the request", () => {
    const metrics = metricsDouble();
    metrics.startInFlight.mockImplementation(() => {
      throw new Error("registry failed");
    });
    metrics.complete.mockImplementation(() => {
      throw new Error("registry failed");
    });
    const request = requestDouble();
    const response = responseDouble();

    expect(() => runMiddleware(metrics, request, response)).not.toThrow();
    expect(() => response.emit("finish")).not.toThrow();
  });
});

describe("MetricsInterceptor", () => {
  it("promotes the provisional gauge to the normalized route", () => {
    const metrics = metricsDouble();
    const state: RequestMetricsState = {
      method: "GET",
      route: "<unmatched>",
      startedAt: process.hrtime.bigint(),
      finalized: false,
      excluded: false,
    };
    const request = {
      route: { path: "/users/:id" },
      [REQUEST_METRICS_STATE]: state,
    } as unknown as MetricsRequest;
    const next: CallHandler = { handle: jest.fn(() => of({ ok: true })) };

    const result = new MetricsInterceptor(
      metrics as unknown as MetricsService,
    ).intercept(contextFor(request), next);

    expect(result).toBeDefined();
    expect(metrics.moveInFlight).toHaveBeenCalledWith(
      "GET",
      "<unmatched>",
      "/users/:id",
    );
    expect(state.route).toBe("/users/:id");
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it("continues business execution when route promotion fails", () => {
    const metrics = metricsDouble();
    metrics.moveInFlight.mockImplementation(() => {
      throw new Error("registry failed");
    });
    const request = {
      route: { path: "/users/:id" },
      [REQUEST_METRICS_STATE]: {
        method: "GET",
        route: "<unmatched>",
        startedAt: process.hrtime.bigint(),
        finalized: false,
        excluded: false,
      },
    } as unknown as MetricsRequest;
    const next: CallHandler = { handle: jest.fn(() => of({ ok: true })) };

    expect(() =>
      new MetricsInterceptor(metrics as unknown as MetricsService).intercept(
        contextFor(request),
        next,
      ),
    ).not.toThrow();
    expect(next.handle).toHaveBeenCalledTimes(1);
  });
});
