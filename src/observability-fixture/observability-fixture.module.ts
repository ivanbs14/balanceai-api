import { Module } from "@nestjs/common";
import { ObservabilityFixtureController } from "./observability-fixture.controller";
import { ObservabilityFixtureGuard } from "./observability-fixture.guard";

@Module({
  controllers: [ObservabilityFixtureController],
  providers: [ObservabilityFixtureGuard],
})
export class ObservabilityFixtureModule {}
