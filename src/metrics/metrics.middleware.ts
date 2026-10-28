import { Injectable, NestMiddleware } from "@nestjs/common";
import { NextFunction, Request, Response } from "express";
import {
  isExcludedPath,
  normalizeMethod,
  normalizeRoute,
  normalizeStatusClass,
  REQUEST_METRICS_STATE,
  RequestMetricsState,
  UNMATCHED_ROUTE,
} from "./metrics.constants";
import { MetricsService } from "./metrics.service";

export type MetricsRequest = Request & {
  [REQUEST_METRICS_STATE]?: RequestMetricsState;
};

@Injectable()
export class MetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: MetricsService) {}

  use(request: MetricsRequest, response: Response, next: NextFunction): void {
    try {
      const state: RequestMetricsState = {
        method: normalizeMethod(request.method),
        route: UNMATCHED_ROUTE,
        startedAt: process.hrtime.bigint(),
        finalized: false,
        excluded: isExcludedPath(request.path),
      };
      request[REQUEST_METRICS_STATE] = state;

      if (!state.excluded) {
        const finalize = () => {
          if (state.finalized) return;
          state.finalized = true;

          try {
            const finalRoute = normalizeRoute(request.route?.path);
            if (finalRoute !== state.route) {
              this.metrics.moveInFlight(state.method, state.route, finalRoute);
              state.route = finalRoute;
            }
            const elapsedNanoseconds =
              process.hrtime.bigint() - state.startedAt;
            this.metrics.complete(
              {
                method: state.method,
                route: state.route,
                status_class: normalizeStatusClass(response.statusCode),
              },
              Number(elapsedNanoseconds) / 1_000_000_000,
            );
          } catch {
            // Observability must never affect a business request.
          }
        };

        response.once("finish", finalize);
        response.once("close", finalize);
        this.metrics.startInFlight({
          method: state.method,
          route: state.route,
        });
      }
    } catch {
      // Observability must never affect a business request.
    }

    next();
  }
}
