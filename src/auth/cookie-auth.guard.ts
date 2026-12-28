import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { Request } from "express";
import { AuthPayload } from "./auth.types";
import { PrismaService } from "../prisma-services/prisma.service";

const AUTH_COOKIE_NAME = "balance_auth";

function readCookieValue(cookieHeader: string | undefined, cookieName: string) {
  if (!cookieHeader) {
    return undefined;
  }

  const cookiePair = cookieHeader
    .split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${cookieName}=`));

  if (!cookiePair) {
    return undefined;
  }

  return decodeURIComponent(cookiePair.slice(cookieName.length + 1));
}

@Injectable()
export class CookieAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthPayload }>();
    let payload: AuthPayload;
    try {
      const token = readCookieValue(request.headers.cookie, AUTH_COOKIE_NAME);
      if (!token) {
        throw new UnauthorizedException("Sessao nao encontrada");
      }
      payload = this.jwtService.verify<AuthPayload>(token);
      if (typeof payload.userId !== "string" || typeof payload.email !== "string" ||
          typeof payload.role !== "string") {
        throw new UnauthorizedException("Sessao invalida");
      }
    } catch {
      throw new UnauthorizedException("Sessao invalida");
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.userId },
      select: { sessionVersion: true },
    });
    if (!user || user.sessionVersion !== (payload.sessionVersion ?? 0)) {
      throw new UnauthorizedException("Sessao invalida");
    }
    request.user = payload;
    return true;
  }
}

export { AUTH_COOKIE_NAME };
