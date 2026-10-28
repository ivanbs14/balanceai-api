import {
  Controller,
  Get,
  HttpCode,
  InternalServerErrorException,
  Param,
  Res,
  UseGuards,
} from "@nestjs/common";
import { Response } from "express";
import { ObservabilityFixtureGuard } from "./observability-fixture.guard";

@Controller("internal/test/observability")
@UseGuards(ObservabilityFixtureGuard)
export class ObservabilityFixtureController {
  @Get("ok/:id")
  ok(@Param("id") id: string, @Res({ passthrough: true }) response?: Response) {
    response?.setHeader("x-observability-rss-bytes", process.memoryUsage().rss);
    return { status: "ok", fixture: id.length > 0 };
  }

  @Get("client-error")
  @HttpCode(400)
  clientError() {
    return { status: "fixture_client_error" };
  }

  @Get("server-error")
  serverError(): never {
    throw new InternalServerErrorException("fixture_server_error");
  }
}
