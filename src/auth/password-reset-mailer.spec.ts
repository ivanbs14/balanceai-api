import { PasswordResetMailer } from "./password-reset-mailer";

describe("e-mail de recuperação", () => {
  const mailer = new PasswordResetMailer();
  const destination = "stored@example.test";
  const token = "test-token";
  let previousEnv: NodeJS.ProcessEnv;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    previousEnv = process.env;
    process.env = {
      ...previousEnv,
      FRONTEND_URL: "https://balance-example.netlify.app",
      RESEND_API_KEY: "test-key",
      PASSWORD_RESET_FROM: "Balance <sender@example.test>",
    };
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 200 }));
  });

  afterEach(() => {
    process.env = previousEnv;
    fetchMock.mockRestore();
  });

  it("usa a origem HTTPS configurada e envia o token no fragmento", async () => {
    await mailer.send(destination, token);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(options).toMatchObject({
      method: "POST",
      headers: { Authorization: "Bearer test-key" },
    });
    const body = JSON.parse(options.body);
    expect(body.from).toBe("Balance <sender@example.test>");
    expect(body.to).toEqual([destination]);
    const link = new URL(body.text.match(/https:\/\/\S+/)[0]);
    expect(link.origin).toBe("https://balance-example.netlify.app");
    expect(link.pathname).toBe("/redefinir-senha");
    expect(link.search).toBe("");
    expect(new URLSearchParams(link.hash.slice(1)).get("token")).toBe(token);
  });

  it.each(["http://localhost:3000", "https://web.example.test/subpath"])(
    "recusa uma origem de recuperação inválida (%s)",
    async (frontendUrl) => {
      process.env.FRONTEND_URL = frontendUrl;
      await expect(mailer.send(destination, token)).rejects.toThrow(
        "PASSWORD_RESET_CONFIG_INVALID",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("não propaga detalhes sensíveis do provedor", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(`falha no envio do token ${token}`, { status: 422 }),
    );
    await expect(mailer.send(destination, token)).rejects.toThrow(
      /^PASSWORD_RESET_SEND_FAILED$/,
    );
  });
});
