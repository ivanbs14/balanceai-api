import { Injectable } from "@nestjs/common";

@Injectable()
export class PasswordResetMailer {
  async send(to: string, token: string) {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.PASSWORD_RESET_FROM?.trim();
    const frontend = new URL(process.env.FRONTEND_URL ?? "");
    if (
      !apiKey ||
      !from ||
      frontend.protocol !== "https:" ||
      frontend.href !== `${frontend.origin}/`
    ) {
      throw new Error("PASSWORD_RESET_CONFIG_INVALID");
    }

    const link = new URL("/redefinir-senha", frontend);
    // Fragments stay in the browser and out of requests to the web host.
    link.hash = new URLSearchParams({ token }).toString();
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: "Defina sua senha do Balance",
        text: `Use o link abaixo para definir sua senha do Balance. Ele é válido por 30 minutos.\n\n${link.href}\n\nSe você não pediu este link, ignore este e-mail.`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("PASSWORD_RESET_SEND_FAILED");
  }
}
