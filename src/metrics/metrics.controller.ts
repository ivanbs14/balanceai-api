import { Controller, Get, NotFoundException, Req, Res } from "@nestjs/common";
import { Request, Response } from "express";
import { MetricsService } from "./metrics.service";

@Controller("internal")
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get("metrics")
  async expose(@Req() request: Request, @Res() response: Response) {
    const authorization = request.headers.authorization;
    if (!this.metrics.isAuthorized(authorization)) {
      throw new NotFoundException(`Cannot GET ${request.path}`);
    }

    response.type(this.metrics.contentType);
    response.send(await this.metrics.metrics());
  }
}
