import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { timingSafeEqual } from "crypto";
import { Request } from "express";

@Injectable()
export class ObservabilityFixtureGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (
      process.env.NODE_ENV === "production" ||
      process.env.OBSERVABILITY_FIXTURES_ENABLED !== "true"
    ) {
      return false;
    }

    const expected = process.env.OBSERVABILITY_FIXTURE_KEY;
    const presented = context
      .switchToHttp()
      .getRequest<Request>()
      .header("x-observability-fixture-key");
    if (!expected || !presented) return false;

    const expectedBuffer = Buffer.from(expected, "utf8");
    const presentedBuffer = Buffer.from(presented, "utf8");
    return (
      expectedBuffer.length === presentedBuffer.length &&
      timingSafeEqual(expectedBuffer, presentedBuffer)
    );
  }
}
