import { timingSafeEqual } from "crypto";
import { Injectable } from "@nestjs/common";
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from "prom-client";
import {
  EVENT_LOOP_MONITORING_PRECISION_MS,
  HTTP_DURATION_BUCKETS,
} from "./metrics.constants";

type HttpLabels = {
  method: string;
  route: string;
  status_class: string;
};

@Injectable()
export class MetricsService {
  private readonly registry = new Registry();
  private readonly requests = new Counter({
    name: "balance_api_http_requests_total",
    help: "Completed Balance API HTTP requests",
    labelNames: ["method", "route", "status_class"],
    registers: [this.registry],
  });
  private readonly duration = new Histogram({
    name: "balance_api_http_request_duration_seconds",
    help: "Balance API HTTP request duration in seconds",
    labelNames: ["method", "route", "status_class"],
    buckets: [...HTTP_DURATION_BUCKETS],
    registers: [this.registry],
  });
  private readonly inFlight = new Gauge({
    name: "balance_api_http_requests_in_flight",
    help: "Balance API HTTP requests currently in flight",
    labelNames: ["method"],
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({
      register: this.registry,
      eventLoopMonitoringPrecision: EVENT_LOOP_MONITORING_PRECISION_MS,
    });
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }

  isAuthorized(
    authorization: string | undefined,
    expectedToken = process.env.METRICS_TOKEN,
  ): boolean {
    if (!expectedToken || !authorization) return false;
    const match = /^Bearer ([^\s]+)$/.exec(authorization);
    if (!match) return false;

    const expected = Buffer.from(expectedToken, "utf8");
    const presented = Buffer.from(match[1], "utf8");
    if (expected.length !== presented.length) return false;
    return timingSafeEqual(expected, presented);
  }

  startInFlight(method: string): void {
    try {
      this.inFlight.inc({ method });
    } catch {
      // Observability must never affect a business request.
    }
  }

  complete(labels: HttpLabels, durationSeconds: number): void {
    try {
      this.inFlight.dec({ method: labels.method });
      this.requests.inc(labels);
      this.duration.observe(labels, Math.max(0, durationSeconds));
    } catch {
      // Observability must never affect a business request.
    }
  }
}
