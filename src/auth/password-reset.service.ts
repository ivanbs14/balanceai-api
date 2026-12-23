import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import * as bcrypt from "bcrypt";
import { PrismaService } from "../prisma-services/prisma.service";
import { ConfirmPasswordResetDto } from "./dto/password-reset.dto";
import { PasswordResetMailer } from "./password-reset-mailer";

const LINK_LIFETIME_MS = 30 * 60_000;
const MAX_PENDING_REQUESTS = 32;
function invalidLink() {
  return new BadRequestException({
    code: "PASSWORD_RESET_INVALID_LINK",
    message:
      "Este link é inválido ou expirou. Solicite outro link para definir sua senha.",
  });
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private pendingRequests = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: PasswordResetMailer,
  ) {}

  enqueue(email: string) {
    if (this.pendingRequests >= MAX_PENDING_REQUESTS) {
      this.logger.warn({ event: "password_reset_queue_full" });
      return;
    }
    this.pendingRequests += 1;
    void this.issueLink(email).finally(() => {
      this.pendingRequests -= 1;
    });
  }

  private async issueLink(email: string) {
    let deliveryStarted = false;
    try {
      // Use the saved address and skip all case-insensitive collisions.
      const matches = await this.prisma.$queryRaw<
        { id: string; email: string }[]
      >`
        SELECT "id", "email" FROM "User" WHERE lower("email") = lower(${email}) LIMIT 2
      `;
      if (matches.length !== 1) return;

      const [user] = matches;
      const token = randomBytes(32).toString("base64url");
      const { count } = await this.prisma.user.updateMany({
        where: { id: user.id, email: user.email },
        data: {
          passwordResetTokenHash: hashToken(token),
          passwordResetExpiresAt: new Date(Date.now() + LINK_LIFETIME_MS),
        },
      });
      if (count !== 1) return;

      deliveryStarted = true;
      await this.mailer.send(user.email, token);
    } catch {
      this.logger.warn({
        event: deliveryStarted
          ? "password_reset_delivery_failed"
          : "password_reset_issue_failed",
      });
    }
  }

  async confirm({
    token,
    password,
    passwordConfirmation,
  }: ConfirmPasswordResetDto) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw invalidLink();
    }
    if (password !== passwordConfirmation) {
      throw new BadRequestException("As senhas não coincidem.");
    }
    if (
      Array.from(password).length < 15 ||
      Buffer.byteLength(password, "utf8") > 72
    ) {
      throw new BadRequestException(
        "A senha deve ter pelo menos 15 caracteres e até 72 bytes.",
      );
    }

    const tokenHash = hashToken(token);
    let updated = 0;
    try {
      const pending = await this.prisma.user.findUnique({
        where: { passwordResetTokenHash: tokenHash },
        select: { passwordResetExpiresAt: true },
      });
      if (
        pending?.passwordResetExpiresAt &&
        pending.passwordResetExpiresAt > new Date()
      ) {
        const passwordHash = await bcrypt.hash(password, 10);
        // Recheck the token and expiry inside the atomic write after bcrypt.
        updated = await this.prisma.$executeRaw`
          UPDATE "User"
          SET "password" = ${passwordHash},
              "passwordResetTokenHash" = NULL,
              "passwordResetExpiresAt" = NULL,
              "sessionVersion" = "sessionVersion" + 1
          WHERE "passwordResetTokenHash" = ${tokenHash}
            AND "passwordResetExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
        `;
      }
    } catch {
      this.logger.error({ event: "password_reset_confirm_failed" });
      throw new ServiceUnavailableException(
        "Não foi possível definir a senha agora. Tente novamente.",
      );
    }
    if (updated !== 1) throw invalidLink();
  }
}
