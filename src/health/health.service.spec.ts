import { HttpStatus } from "@nestjs/common";
import { Response } from "express";
import { PrismaService } from "../prisma-services/prisma.service";
import { HealthController } from "./health.controller";
import { HealthService, READINESS_TIMEOUT_MS } from "./health.service";

type PrismaDouble = Pick<PrismaService, "$queryRawUnsafe">;

function createSubject(query: jest.Mock) {
  const prisma = { $queryRawUnsafe: query } as PrismaDouble;
  const service = new HealthService(prisma as PrismaService);
  const controller = new HealthController(service);
  return { controller, service };
}

function responseDouble() {
  return {
    status: jest.fn().mockReturnThis(),
  } as unknown as Response;
}

describe("HealthService", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("reports liveness without consulting PostgreSQL", () => {
    const query = jest.fn();
    const { service } = createSubject(query);

    expect(service.live()).toEqual({ status: "ok" });
    expect(query).not.toHaveBeenCalled();
  });

  it("reports readiness after running only SELECT 1", async () => {
    const query = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    const { controller, service } = createSubject(query);

    await expect(service.ready()).resolves.toBe(true);
    await expect(controller.ready(responseDouble())).resolves.toEqual({
      status: "ok",
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(1, "SELECT 1");
    expect(query).toHaveBeenNthCalledWith(2, "SELECT 1");
  });

  it("returns the minimal unavailable response when PostgreSQL rejects", async () => {
    const query = jest.fn().mockRejectedValue(new Error("private db host"));
    const { controller } = createSubject(query);
    const response = responseDouble();

    await expect(controller.ready(response)).resolves.toEqual({
      status: "unavailable",
    });
    expect(response.status).toHaveBeenCalledWith(
      HttpStatus.SERVICE_UNAVAILABLE,
    );
    expect(query).toHaveBeenCalledWith("SELECT 1");
  });

  it("controls a synchronous Prisma failure as unavailable", async () => {
    const query = jest.fn(() => {
      throw new Error("private synchronous database failure");
    });
    const { controller } = createSubject(query);
    const response = responseDouble();

    await expect(controller.ready(response)).resolves.toEqual({
      status: "unavailable",
    });
    expect(response.status).toHaveBeenCalledWith(
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  });

  it("becomes unavailable after the bounded readiness timeout", async () => {
    jest.useFakeTimers();
    const query = jest.fn().mockReturnValue(new Promise(() => undefined));
    const { service } = createSubject(query);

    const readiness = service.ready();
    await jest.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS - 1);
    let settled = false;
    void readiness.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    await expect(readiness).resolves.toBe(false);
    expect(query).toHaveBeenCalledWith("SELECT 1");
  });
});
