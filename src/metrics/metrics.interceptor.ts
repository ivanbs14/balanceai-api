import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { Observable } from "rxjs";
import { normalizeRoute, REQUEST_METRICS_STATE } from "./metrics.constants";
import { MetricsRequest } from "./metrics.middleware";
import { MetricsService } from "./metrics.service";

@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    try {
      const request = context.switchToHttp().getRequest<MetricsRequest>();
      const state = request[REQUEST_METRICS_STATE];

      if (state && !state.excluded && !state.finalized) {
        const route = normalizeRoute(request.route?.path);
        if (route !== state.route) {
          this.metrics.moveInFlight(state.method, state.route, route);
          state.route = route;
        }
      }
    } catch {
      // Observability must never affect a business request.
    }

    return next.handle();
  }
}
