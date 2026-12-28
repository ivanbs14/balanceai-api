import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Req,
  Query,
  Post,
  Res,
  UnauthorizedException,
  ConflictException,
  UseGuards,
} from "@nestjs/common";
import { Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { AuthService } from "./auth.service";
import { LoginDto } from "./dto/login.dto";
import { CookieAuthGuard, AUTH_COOKIE_NAME } from "./cookie-auth.guard";
import { CurrentUser } from "./current-user.decorator";
import { AuthPayload, SessionAccount } from "./auth.types";
import { UserService } from "../user/service";
import { RateLimitService } from "../security/rate-limit.service";
import { LinkGoogleDto } from "./dto/link-google.dto";
import { ConfirmPasswordResetDto, RequestPasswordResetDto } from "./dto/password-reset.dto";
import { PasswordResetService } from "./password-reset.service";

const GOOGLE_OAUTH_STATE_COOKIE = "balance_google_oauth_state";
const GOOGLE_LINK_COOKIE = "balance_google_link";
const AUTH_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function getCookieSameSite() {
  return process.env.NODE_ENV === "production" ? "None" : "Lax";
}

function shouldUseSecureCookie() {
  return process.env.NODE_ENV === "production";
}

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

  try {
    return decodeURIComponent(cookiePair.slice(cookieName.length + 1));
  } catch {
    return undefined;
  }
}

function buildAuthCookie(token: string) {
  const cookieParts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    `SameSite=${getCookieSameSite()}`,
    `Max-Age=${AUTH_COOKIE_MAX_AGE_SECONDS}`,
  ];

  if (shouldUseSecureCookie()) {
    cookieParts.push("Secure");
  }

  return cookieParts.join("; ");
}

function buildExpiredAuthCookie() {
  const cookieParts = [
    `${AUTH_COOKIE_NAME}=`,
    "HttpOnly",
    "Path=/",
    `SameSite=${getCookieSameSite()}`,
    "Max-Age=0",
  ];

  if (shouldUseSecureCookie()) {
    cookieParts.push("Secure");
  }

  return cookieParts.join("; ");
}

function buildOauthStateCookie(state: string) {
  const cookieParts = [
    `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}`,
    "HttpOnly",
    "Path=/",
    `SameSite=${getCookieSameSite()}`,
    "Max-Age=600",
  ];

  if (shouldUseSecureCookie()) {
    cookieParts.push("Secure");
  }

  return cookieParts.join("; ");
}

function buildExpiredOauthStateCookie() {
  const cookieParts = [
    `${GOOGLE_OAUTH_STATE_COOKIE}=`,
    "HttpOnly",
    "Path=/",
    `SameSite=${getCookieSameSite()}`,
    "Max-Age=0",
  ];

  if (shouldUseSecureCookie()) {
    cookieParts.push("Secure");
  }

  return cookieParts.join("; ");
}

function buildGoogleLinkCookie(token: string, throughWebProxy: boolean) {
  const path = throughWebProxy ? "/api/auth/google" : "/auth/google";
  const maxAge = token ? 600 : 0;
  return `${GOOGLE_LINK_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=${path}; SameSite=${getCookieSameSite()}; Max-Age=${maxAge}${shouldUseSecureCookie() ? "; Secure" : ""}`;
}

function getWebProxyClientIp(request: Request): string | undefined {
  const secret = process.env.BALANCE_WEB_PROXY_SECRET;
  const suppliedSecret = request.get("X-Balance-Proxy-Secret");
  const clientIp = request.get("X-Balance-Client-IP");
  if (!secret || !suppliedSecret || !clientIp || !isIP(clientIp)) return;

  const expected = Buffer.from(secret);
  const supplied = Buffer.from(suppliedSecret);
  if (
    expected.length === supplied.length &&
    timingSafeEqual(expected, supplied)
  ) {
    return clientIp;
  }
}

function getClientIp(request: Request, proxyIp?: string) {
  return proxyIp || request.ip || request.socket.remoteAddress || "unknown";
}

function getFrontendBaseUrl() {
  return process.env.FRONTEND_URL ?? "http://localhost:3000";
}

function buildFrontendErrorUrl(errorCode: string) {
  const url = new URL(getFrontendBaseUrl());
  url.searchParams.set("auth_error", errorCode);
  return url.toString();
}

@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly userService: UserService,
    private readonly rateLimit: RateLimitService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @Post()
  async login(
    @Body() loginDto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.rateLimit.checkLogin(
      getClientIp(request, getWebProxyClientIp(request)),
      loginDto.email,
    );
    const { sessionVersion, ...user } = await this.authService.validateUser(
      loginDto.email,
      loginDto.password,
    );
    const token = this.authService.issueToken({ ...user, sessionVersion });

    res.setHeader("Set-Cookie", buildAuthCookie(token));

    return {
      user,
    };
  }

  @Post("password-reset/request")
  @HttpCode(202)
  @Header("Cache-Control", "no-store")
  requestPasswordReset(
    @Body() { email }: RequestPasswordResetDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const ip = getClientIp(request, getWebProxyClientIp(request));
    if (this.rateLimit.allowPasswordResetRequest(ip, email)) {
      response.once("finish", () => {
        setImmediate(() => this.passwordReset.enqueue(email));
      });
    }
    return {
      message: "Se este e-mail estiver cadastrado, você receberá um link para definir sua senha.",
    };
  }

  @Post("password-reset/confirm")
  @HttpCode(204)
  @Header("Cache-Control", "no-store")
  async confirmPasswordReset(@Body() data: ConfirmPasswordResetDto, @Req() request: Request) {
    this.rateLimit.checkPasswordResetConfirm(getClientIp(request, getWebProxyClientIp(request)));
    await this.passwordReset.confirm(data);
  }

  @Get("google")
  googleLogin(@Req() request: Request, @Res() res: Response) {
    const proxyIp = getWebProxyClientIp(request);
    const throughWebProxy = Boolean(proxyIp);
    this.rateLimit.checkOAuth(getClientIp(request, proxyIp));
    const state = this.authService.generateOauthState();
    const authorizationUrl = this.authService.buildGoogleAuthorizationUrl(
      state,
      throughWebProxy,
    );

    res.setHeader("Set-Cookie", [
      buildOauthStateCookie(state),
      buildGoogleLinkCookie("", throughWebProxy),
    ]);
    return res.redirect(authorizationUrl);
  }

  @Post("google/link")
  @UseGuards(CookieAuthGuard)
  async startGoogleLink(
    @Body() data: LinkGoogleDto,
    @CurrentUser() user: AuthPayload,
    @Req() request: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const proxyIp = getWebProxyClientIp(request);
    const throughWebProxy = Boolean(proxyIp);
    this.rateLimit.checkOAuth(getClientIp(request, proxyIp));
    const state = this.authService.generateOauthState();
    const token = await this.authService.issueGoogleLinkToken(user.userId, data.currentPassword, state);
    const authorizationUrl = this.authService.buildGoogleAuthorizationUrl(
      state,
      throughWebProxy,
    );
    res.setHeader("Set-Cookie", [
      buildOauthStateCookie(state),
      buildGoogleLinkCookie(token, throughWebProxy),
    ]);
    return { authorizationUrl };
  }

  @Get("google/callback")
  async googleCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Req() request: Request,
    @Res() res: Response,
  ) {
    const proxyIp = getWebProxyClientIp(request);
    const throughWebProxy = Boolean(proxyIp);
    this.rateLimit.checkOAuth(getClientIp(request, proxyIp));
    const expiredGoogleCookies = [
      buildExpiredOauthStateCookie(),
      buildGoogleLinkCookie("", throughWebProxy),
    ];
    const expectedState = readCookieValue(
      request.headers.cookie,
      GOOGLE_OAUTH_STATE_COOKIE,
    );
    const linkToken = readCookieValue(request.headers.cookie, GOOGLE_LINK_COOKIE);

    if (!code || !state || !expectedState || state !== expectedState) {
      res.setHeader("Set-Cookie", expiredGoogleCookies);
      return res.redirect(buildFrontendErrorUrl("google_state_invalid"));
    }

    try {
      const accessToken = await this.authService.exchangeGoogleCodeForAccessToken(
        code,
        throughWebProxy,
      );
      const profile = await this.authService.fetchGoogleProfile(accessToken);

      if (profile.email_verified !== true) {
        throw new UnauthorizedException("Conta Google sem e-mail verificado");
      }

      let user: SessionAccount;
      if (linkToken) {
        const { userId, sessionVersion } = this.authService.verifyGoogleLinkToken(linkToken, state);
        user = await this.authService.linkGoogleUser(userId, profile, sessionVersion);
      } else {
        user = await this.authService.findOrCreateGoogleUser(profile);
      }
      const token = this.authService.issueToken(user);

      res.setHeader("Set-Cookie", [buildAuthCookie(token), ...expiredGoogleCookies]);

      return res.redirect(getFrontendBaseUrl());
    } catch (error) {
      res.setHeader("Set-Cookie", expiredGoogleCookies);
      return res.redirect(buildFrontendErrorUrl(error instanceof ConflictException ? "google_link_required" : "google_login_failed"));
    }
  }

  @UseGuards(CookieAuthGuard)
  @Get("me")
  async me(@CurrentUser() user: AuthPayload) {
    return {
      user: await this.userService.getAuthUserById(user.userId),
    };
  }

  @Post("logout")
  async logout(@Res({ passthrough: true }) res: Response) {
    res.setHeader("Set-Cookie", buildExpiredAuthCookie());

    return {
      success: true,
    };
  }
}
