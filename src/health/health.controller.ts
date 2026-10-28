import { Controller, Get, HttpStatus, Res } from "@nestjs/common";
import { Response } from "express";
import { HealthService } from "./health.service";

type HealthResponse = { status: "ok" } | { status: "unavailable" };

@Controller("health")
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get("live")
  live(): HealthResponse {
    return this.healthService.live();
  }

  @Get("ready")
  async ready(
    @Res({ passthrough: true }) response: Response,
  ): Promise<HealthResponse> {
    if (await this.healthService.ready()) return { status: "ok" };

    response.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: "unavailable" };
  }
}
