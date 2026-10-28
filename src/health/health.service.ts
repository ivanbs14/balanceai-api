import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma-services/prisma.service";

export const READINESS_TIMEOUT_MS = 500;

export type LiveStatus = { status: "ok" };

@Injectable()
export class HealthService {
  constructor(private readonly prisma: PrismaService) {}

  live(): LiveStatus {
    return { status: "ok" };
  }

  async ready(): Promise<boolean> {
    const database = Promise.resolve()
      .then(() => this.prisma.$queryRawUnsafe("SELECT 1"))
      .then(
        () => true,
        () => false,
      );
    let timeout: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), READINESS_TIMEOUT_MS);
    });

    try {
      return await Promise.race([database, timedOut]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
