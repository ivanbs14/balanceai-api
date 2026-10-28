import {
  Controller,
  Get,
  HttpCode,
  InternalServerErrorException,
  Param,
  Post,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import { request as httpRequest } from "http";
import { AddressInfo } from "net";
import * as request from "supertest";
import { HealthModule } from "../src/health/health.module";
import { MetricsModule } from "../src/metrics/metrics.module";
import { PrismaService } from "../src/prisma-services/prisma.service";

const METRICS_TOKEN = "test-metrics-token-with-at-least-32-bytes";

@Controller()
class ObservabilityFixtureController {
  @Get("metric-fixture/:id")
  fixture(@Param("id") id: string) {
    return { id: id.length };
  }

  @Get("metric-client-error")
  @HttpCode(400)
  clientError() {
    return { status: "bad" };
  }

  @Get("metric-server-error")
  serverError() {
    throw new InternalServerErrorException();
  }

  @Post("metric-payload")
  payload() {
    return { accepted: true };
  }

  @Get("metric-delay/:id")
  async delayed() {
    await new Promise((resolve) => setTimeout(resolve, 250));
    return { status: "done" };
  }
}

describe("metrics and health contracts (e2e)", () => {
  let app: INestApplication;
  const query = jest.fn();
  const previousToken = process.env.METRICS_TOKEN;

  async function metrics() {
    return request(app.getHttpServer())
      .get("/internal/metrics")
      .set("Authorization", `Bearer ${METRICS_TOKEN}`)
      .expect(200);
  }

  beforeAll(async () => {
    process.env.METRICS_TOKEN = METRICS_TOKEN;
    const module = await Test.createTestingModule({
      imports: [MetricsModule, HealthModule],
      controllers: [ObservabilityFixtureController],
    })
      .overrideProvider(PrismaService)
      .useValue({ $queryRawUnsafe: query })
      .compile();

    app = module.createNestApplication();
    await app.listen(0, "127.0.0.1");
  });

  afterAll(async () => {
    await app.close();
    if (previousToken === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = previousToken;
  });

  beforeEach(() => {
    query.mockReset();
  });

  it("hides the metrics endpoint unless the exact bearer token is supplied", async () => {
    const unmatched = await request(app.getHttpServer())
      .get("/internal/metrics-disabled")
      .expect(404);
    const missing = await request(app.getHttpServer())
      .get("/internal/metrics")
      .expect(404);
    expect(missing.body).toEqual({
      ...unmatched.body,
      message: "Cannot GET /internal/metrics",
    });
    expect(missing.headers["www-authenticate"]).toBeUndefined();
    await request(app.getHttpServer())
      .get("/internal/metrics")
      .set("Authorization", "Basic invalid")
      .expect(404);
    await request(app.getHttpServer())
      .get("/internal/metrics")
      .set("Authorization", "Bearer wrong-token")
      .expect(404);

    delete process.env.METRICS_TOKEN;
    await request(app.getHttpServer())
      .get("/internal/metrics")
      .set("Authorization", `Bearer ${METRICS_TOKEN}`)
      .expect(404);
    process.env.METRICS_TOKEN = METRICS_TOKEN;

    const response = await metrics();
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.text).toContain("balance_api_http_requests_total");
    expect(response.text).toContain(
      "balance_api_http_request_duration_seconds",
    );
    expect(response.text).toContain("balance_api_http_requests_in_flight");
  });

  it("uses only normalized low-cardinality labels for 2xx, 4xx and 5xx", async () => {
    const concreteIds = Array.from(
      { length: 20 },
      (_, index) => `private-id-${index + 1}`,
    );
    for (const id of concreteIds) {
      await request(app.getHttpServer())
        .get(`/metric-fixture/${id}?token=private-query-secret`)
        .set("Cookie", "balance_auth=private-cookie-secret")
        .set("Authorization", "Bearer private-header-secret")
        .expect(200);
    }
    await request(app.getHttpServer()).get("/metric-client-error").expect(400);
    await request(app.getHttpServer()).get("/metric-server-error").expect(500);
    await request(app.getHttpServer())
      .post("/metric-payload")
      .send({
        email: "private@example.test",
        amount: 918273645,
        password: "private-payload-secret",
      })
      .expect(201);
    await request(app.getHttpServer())
      .get("/missing/private-concrete-path?token=missing-query-secret")
      .expect(404);

    const output = (await metrics()).text;
    expect(output).toContain(
      'method="GET",route="/metric-fixture/:id",status_class="2xx"} 20',
    );
    expect(output).toContain(
      'method="GET",route="/metric-client-error",status_class="4xx"} 1',
    );
    expect(output).toContain(
      'method="GET",route="/metric-server-error",status_class="5xx"} 1',
    );
    expect(output).toContain('route="<unmatched>"');
    expect(output).not.toMatch(
      /private-id-|private-query-secret|private-cookie-secret|private-header-secret|private@example\.test|918273645|private-payload-secret|private-concrete-path|missing-query-secret/,
    );
    expect(output).toContain(
      'balance_api_http_requests_in_flight{method="GET",route="/metric-fixture/:id"} 0',
    );
  });

  it("excludes metrics and every health endpoint from HTTP series", async () => {
    query.mockResolvedValue([{ result: 1 }]);
    await request(app.getHttpServer())
      .get("/health/live")
      .expect(200, { status: "ok" });
    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(200, { status: "ok" });
    await request(app.getHttpServer()).get("/health/private").expect(404);

    const output = (await metrics()).text;
    expect(output).not.toMatch(
      /route="\/internal\/metrics"|route="\/health\//,
    );
  });

  it("keeps liveness independent and returns controlled readiness bodies", async () => {
    await request(app.getHttpServer())
      .get("/health/live")
      .expect(200, { status: "ok" });
    expect(query).not.toHaveBeenCalled();

    query.mockResolvedValueOnce([{ result: 1 }]);
    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(200, { status: "ok" });
    expect(query).toHaveBeenLastCalledWith("SELECT 1");

    query.mockRejectedValueOnce(new Error("private-db-host:5432"));
    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(503, { status: "unavailable" });
  });

  it("bounds an unavailable readiness response to 500 ms plus HTTP overhead", async () => {
    query.mockReturnValueOnce(new Promise(() => undefined));
    const startedAt = Date.now();
    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(503, { status: "unavailable" });
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeGreaterThanOrEqual(490);
    expect(elapsed).toBeLessThan(850);
  });

  it("decrements the in-flight gauge after the client closes early", async () => {
    const address = app.getHttpServer().address() as AddressInfo;
    await new Promise<void>((resolve, reject) => {
      const pending = httpRequest({
        host: "127.0.0.1",
        port: address.port,
        path: "/metric-delay/private-aborted-id",
        method: "GET",
      });
      const safetyTimeout = setTimeout(() => {
        pending.destroy();
        reject(new Error("aborted request did not close"));
      }, 1_000);
      pending.on("error", () => undefined);
      pending.on("close", () => {
        clearTimeout(safetyTimeout);
        resolve();
      });
      pending.end();
      setTimeout(() => pending.destroy(), 30);
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const output = (await metrics()).text;
    expect(output).toContain(
      'balance_api_http_requests_in_flight{method="GET",route="/metric-delay/:id"} 0',
    );
    expect(output).not.toContain("private-aborted-id");
  });
});
