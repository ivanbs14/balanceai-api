import { EventEmitter } from "events";
import { Response } from "express";
import {
  REQUEST_METRICS_STATE,
} from "./metrics.constants";
import { MetricsMiddleware, MetricsRequest } from "./metrics.middleware";
import { MetricsService } from "./metrics.service";

type MetricsDouble = Pick<
  MetricsService,
  "startInFlight" | "complete"
>;

function metricsDouble(): jest.Mocked<MetricsDouble> {
  return {
    startInFlight: jest.fn(),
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

describe("MetricsMiddleware", () => {
  it("starts provisionally and completes a finished request once", () => {
    const metrics = metricsDouble();
    const request = requestDouble();
    const response = responseDouble(201);

    runMiddleware(metrics, request, response);

    expect(metrics.startInFlight).toHaveBeenCalledWith("GET");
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
