import { INestApplication, ValidationPipe } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { Test } from "@nestjs/testing";
import * as bcrypt from "bcrypt";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import * as request from "supertest";
import { AuthModule } from "../src/auth/auth.module";
import { AuthService } from "../src/auth/auth.service";
import { PasswordResetMailer } from "../src/auth/password-reset-mailer";
import { PasswordResetService } from "../src/auth/password-reset.service";
import { PrismaService } from "../src/prisma-services/prisma.service";
import { csrfOriginMiddleware } from "../src/security/csrf.middleware";

const testUrl = process.env.TEST_DATABASE_URL;
const parsed = testUrl && new URL(testUrl);
if (
  !parsed ||
  process.env.DATABASE_URL !== testUrl ||
  !parsed.pathname.endsWith("_test") ||
  !["127.0.0.1", "localhost", "postgres"].includes(parsed.hostname)
) {
  throw new Error(
    "Use DATABASE_URL e TEST_DATABASE_URL iguais em um banco de teste isolado.",
  );
}

const origin = "https://web.example.test";
const oldPassword = "senha-velha-de-teste";
const newPassword = "nova-senha-de-teste";
const publicMessage =
  "Se este e-mail estiver cadastrado, você receberá um link para definir sua senha.";

describe("recuperação de senha via HTTP e PostgreSQL", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let jwt: JwtService;
  let reset: PasswordResetService;
  let oldHash: string;
  let clientSequence = 1;
  const userIds: string[] = [];
  const mailer = { send: jest.fn<Promise<void>, [string, string]>() };

  beforeAll(async () => {
    process.env.JWT_SECRET = "password-reset-integration-tests-only";
    process.env.BALANCE_WEB_PROXY_SECRET = "password-reset-test-proxy";
    const module = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(PasswordResetMailer)
      .useValue(mailer)
      .compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.use(csrfOriginMiddleware([origin]));
    await app.init();
    prisma = module.get(PrismaService);
    auth = module.get(AuthService);
    jwt = module.get(JwtService);
    reset = module.get(PasswordResetService);
    oldHash = await bcrypt.hash(oldPassword, 4);
  });

  beforeEach(() => {
    mailer.send.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
    await app?.close();
  });

  async function createUser(
    googleSub?: string,
    email = `Mixed-${randomUUID()}@example.test`,
  ) {
    const user = await prisma.user.create({
      data: {
        name: "Conta de teste",
        email,
        googleSub,
        password: googleSub ? null : oldHash,
      },
    });
    userIds.push(user.id);
    return user;
  }

  function post(path: string, ip = `192.0.2.${clientSequence++}`) {
    return request(app.getHttpServer())
      .post(path)
      .set("Origin", origin)
      .set("X-Balance-Client-IP", ip)
      .set("X-Balance-Proxy-Secret", process.env.BALANCE_WEB_PROXY_SECRET);
  }

  function ask(email: string, ip?: string) {
    return post("/auth/password-reset/request", ip).send({ email });
  }

  async function waitFor(condition: () => boolean) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (condition()) return;
      await setTimeout(10);
    }
    throw new Error("A tarefa de recuperação não foi processada.");
  }

  async function issue(email: string) {
    const next = mailer.send.mock.calls.length;
    await ask(email).expect(202, { message: publicMessage });
    await waitFor(() => mailer.send.mock.calls.length > next);
    return mailer.send.mock.calls[next];
  }

  function confirm(
    token: string,
    password = newPassword,
    passwordConfirmation = password,
  ) {
    return post("/auth/password-reset/confirm").send({
      token,
      password,
      passwordConfirmation,
    });
  }

  function login(email: string, password: string) {
    return post("/auth").send({ email, password });
  }

  function session(cookie: string) {
    return request(app.getHttpServer()).get("/auth/me").set("Cookie", cookie);
  }

  function legacyCookie(user: { id: string; email: string; role: string }) {
    return `balance_auth=${jwt.sign({ userId: user.id, email: user.email, role: user.role })}`;
  }

  function sessionCookie(response: request.Response) {
    const cookies = response.headers["set-cookie"] as unknown as string[];
    return cookies[0].split(";")[0];
  }

  it("não aguarda entrega, usa o destino salvo e não envia para contas ausentes ou ambíguas", async () => {
    const user = await createUser();
    const ambiguous = await createUser();
    await createUser(undefined, ambiguous.email.toLowerCase());
    let finishDelivery: () => void;
    mailer.send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelivery = resolve;
        }),
    );

    try {
      const [to, token] = await issue(user.email.toLowerCase());
      expect(to).toBe(user.email);
      const now = Date.now();
      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(stored.passwordResetTokenHash).toBe(
        createHash("sha256").update(token).digest("hex"),
      );
      expect(stored.passwordResetExpiresAt.getTime() - now).toBeGreaterThan(
        29 * 60_000,
      );
      expect(stored.passwordResetExpiresAt.getTime() - now).toBeLessThanOrEqual(
        30 * 60_000,
      );

      const query = jest.spyOn(prisma, "$queryRaw");
      try {
        await ask(`missing-${randomUUID()}@example.test`).expect(202, {
          message: publicMessage,
        });
        await ask(ambiguous.email).expect(202, { message: publicMessage });
        await ask("e-mail inválido").expect(400);
        await waitFor(() => query.mock.results.length === 2);
        await Promise.all(query.mock.results.map(({ value }) => value));
        expect(mailer.send).toHaveBeenCalledTimes(1);
      } finally {
        query.mockRestore();
      }
    } finally {
      finishDelivery?.();
    }
  });

  it("permite outro pedido após falha de envio e limita pedidos por endereço e IP", async () => {
    const user = await createUser();
    const missing = `missing-${randomUUID()}@example.test`;
    const enqueue = jest.spyOn(reset, "enqueue");
    try {
      mailer.send.mockRejectedValueOnce(
        new Error("falha simulada do provedor"),
      );
      const [, firstToken] = await issue(user.email);
      const [, secondToken] = await issue(user.email);
      const [, thirdToken] = await issue(user.email);
      await ask(user.email.toLowerCase()).expect(202, {
        message: publicMessage,
      });
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await ask(missing).expect(202, { message: publicMessage });
      }
      await waitFor(
        () =>
          enqueue.mock.calls.filter(([email]) => email === missing).length >= 3,
      );
      expect(
        enqueue.mock.calls.filter(
          ([email]) => email.toLowerCase() === user.email.toLowerCase(),
        ),
      ).toHaveLength(3);
      expect(
        enqueue.mock.calls.filter(([email]) => email === missing),
      ).toHaveLength(3);
      await confirm(firstToken).expect(400);
      await confirm(secondToken).expect(400);

      const ip = "198.51.100.24";
      for (let index = 0; index < 15; index += 1) {
        await ask(`limit-${index}@example.test`, ip).expect(202, {
          message: publicMessage,
        });
      }
      await ask(user.email, ip).expect(202, { message: publicMessage });
      const available = await createUser();
      await ask(available.email, ip).expect(202, { message: publicMessage });
      await confirm(thirdToken).expect(204);
      expect(enqueue).not.toHaveBeenCalledWith(available.email);
    } finally {
      enqueue.mockRestore();
    }
  });

  it("aceita só uma de duas confirmações concorrentes e revoga as sessões apenas da conta", async () => {
    const user = await createUser();
    const other = await createUser();
    const prior = sessionCookie(
      await login(user.email, oldPassword).expect(201),
    );
    const [, token] = await issue(user.email);
    await request(app.getHttpServer())
      .get("/auth/password-reset/confirm")
      .expect(404);
    await confirm(token, newPassword, "outra-senha-de-teste").expect(400);
    await confirm(token, "🔒".repeat(19)).expect(400);
    await confirm(token, "curta").expect(400);
    await session(prior).expect(200);

    const responses = await Promise.all([confirm(token), confirm(token)]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      204, 400,
    ]);
    const reused = await confirm(token).expect(400);
    const invalid = await confirm(randomBytes(32).toString("base64url")).expect(
      400,
    );
    const malformed = await confirm("inválido").expect(400);
    expect(reused.body).toEqual(invalid.body);
    expect(malformed.body).toEqual(invalid.body);
    await session(prior).expect(401);
    await session(legacyCookie(user)).expect(401);
    await session(legacyCookie(other)).expect(200);
    await login(user.email, oldPassword).expect(401);
    await session(
      sessionCookie(await login(user.email, newPassword).expect(201)),
    ).expect(200);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
    });
    expect(stored.sessionVersion).toBe(1);
    expect(stored.passwordResetTokenHash).toBeNull();
    expect(stored.passwordResetExpiresAt).toBeNull();
  });

  it("invalida por expiração, alteração de e-mail e troca autenticada de senha", async () => {
    const user = await createUser();
    const [, expired] = await issue(user.email);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordResetExpiresAt: new Date(Date.now() - 1000) },
    });
    const expiredResponse = await confirm(expired).expect(400);

    const [, staleEmail] = await issue(user.email);
    const moved = `new-${user.email}`;
    await prisma.user.update({
      where: { id: user.id },
      data: { email: moved },
    });
    await prisma.user.update({
      where: { id: user.id },
      data: { email: user.email },
    });
    expect((await confirm(staleEmail).expect(400)).body).toEqual(
      expiredResponse.body,
    );

    const [, stalePassword] = await issue(user.email);
    const update = () =>
      request(app.getHttpServer())
        .put(`/user/${user.id}`)
        .set("Origin", origin)
        .set("Cookie", legacyCookie(user));
    await update().send({ password: newPassword }).expect(400);
    await update()
      .send({ password: newPassword, currentPassword: oldPassword })
      .expect(200);
    expect((await confirm(stalePassword).expect(400)).body).toEqual(
      expiredResponse.body,
    );
    await login(user.email, newPassword).expect(201);

    const staleLink = jwt.sign({
      kind: "google-link",
      userId: user.id,
      sessionVersion: 0,
    });
    await session(`balance_auth=${staleLink}`).expect(401);
  });

  it("define a primeira senha e preserva a identidade e o login Google", async () => {
    const user = await createUser(randomUUID());
    const exchange = jest
      .spyOn(auth, "exchangeGoogleCodeForAccessToken")
      .mockResolvedValue("fake");
    const profile = jest.spyOn(auth, "fetchGoogleProfile").mockResolvedValue({
      sub: user.googleSub,
      email: user.email,
      email_verified: true,
    });
    const googleLogin = () =>
      request(app.getHttpServer())
        .get("/auth/google/callback?code=fake&state=fake")
        .set("Cookie", "balance_google_oauth_state=fake");
    try {
      const previous = sessionCookie(await googleLogin().expect(302));
      await session(previous).expect(200);
      const [, token] = await issue(user.email);
      await confirm(token).expect(204);
      await session(previous).expect(401);
      const local = await login(user.email, newPassword).expect(201);
      expect(local.body.user).toMatchObject({
        id: user.id,
        hasPassword: true,
        googleLinked: true,
      });
      const google = sessionCookie(await googleLogin().expect(302));
      const current = await session(google).expect(200);
      expect(current.body.user).toEqual(local.body.user);
    } finally {
      exchange.mockRestore();
      profile.mockRestore();
    }
  });
});
