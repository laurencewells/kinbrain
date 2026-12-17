import { DEFAULT_APP_NAME } from "../brand";

export interface OtpEmailParams {
  id: string;
  to: string;
  code: string;
  expiresMinutes: number;
}

export interface EmailSender {
  sendOtp(params: OtpEmailParams): Promise<void>;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildKinbrainOtpHtml(
  code: string,
  expiresMinutes: number,
  appName = DEFAULT_APP_NAME
): string {
  const safeCode = escapeHtml(code);
  const safeName = escapeHtml(appName);
  const preheader = `Enter ${safeCode} in ${safeName} to sign in. Expires in ${expiresMinutes} minutes.`;

  return [
    `<!DOCTYPE html>`,
    `<html lang="en" dir="ltr">`,
    `<head>`,
    `<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />`,
    `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`,
    `<title>Your ${safeName} sign-in code</title>`,
    `</head>`,
    `<body style="margin:0;padding:0;background-color:#FAF8F4;">`,
    `<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:#FAF8F4;">${preheader}</div>`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#FAF8F4;margin:0;padding:0;width:100%;">`,
    `<tr><td align="center" style="padding:32px 16px;">`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="480" style="max-width:480px;width:100%;background-color:#FFFFFF;border:1px solid #E7E2D8;border-radius:14px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1D2420;">`,
    `<tr><td style="padding:28px 28px 24px 28px;">`,
    `<p style="margin:0 0 8px 0;font-size:13px;font-weight:600;letter-spacing:0.6px;text-transform:uppercase;color:#1E6B52;">${safeName}</p>`,
    `<h1 style="margin:0 0 12px 0;font-size:22px;line-height:28px;font-weight:700;color:#1D2420;">Sign in to your household</h1>`,
    `<p style="margin:0 0 20px 0;font-size:15px;line-height:22px;color:#4B5650;">Enter this 6-digit code in the ${safeName} app to continue:</p>`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px 0;">`,
    `<tr><td align="center" style="background-color:#F4F2EC;border:1px solid #DDD6C9;border-radius:10px;padding:18px 16px;">`,
    `<span style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,Courier,monospace;font-size:32px;line-height:36px;font-weight:700;letter-spacing:6px;color:#1D2420;">${safeCode}</span>`,
    `</td></tr>`,
    `</table>`,
    `<p style="margin:0 0 8px 0;font-size:14px;line-height:21px;color:#5F6B66;">This code expires in ${expiresMinutes} minutes.</p>`,
    `<p style="margin:0;font-size:14px;line-height:21px;color:#5F6B66;">If you did not request this code, you can safely ignore this email.</p>`,
    `</td></tr>`,
    `<tr><td style="padding:16px 28px 22px 28px;border-top:1px solid #E7E2D8;font-size:12px;line-height:18px;color:#6E7A74;">`,
    `Sent by ${safeName}, your household's family memory.`,
    `</td></tr>`,
    `</table>`,
    `</td></tr>`,
    `</table>`,
    `</body>`,
    `</html>`,
  ].join("");
}

export class ResendEmailSender implements EmailSender {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl?: typeof fetch,
    private readonly replyTo?: string,
    private readonly appName: string = DEFAULT_APP_NAME
  ) {}

  async sendOtp(params: OtpEmailParams): Promise<void> {
    if (!this.apiKey) {
      throw new Error("RESEND_API_KEY is not configured");
    }

    const brand = this.appName;
    const subject = `Your ${brand} sign-in code: ${params.code}`;
    const text = [
      `Your ${brand} sign-in code is: ${params.code}`,
      "",
      `It expires in ${params.expiresMinutes} minutes.`,
      "If you did not request this code, you can safely ignore this email.",
      "",
      `Sent by ${brand}.`,
    ].join("\n");

    const html = buildKinbrainOtpHtml(params.code, params.expiresMinutes, brand);

    const payload: Record<string, unknown> = {
      from: this.from,
      to: [params.to],
      subject,
      text,
      html,
      tags: [{ name: "category", value: "auth_otp" }],
    };
    const replyTo = this.replyTo?.trim();
    if (replyTo) {
      payload.reply_to = replyTo;
    }

    const doFetch = this.fetchImpl;
    const init: RequestInit = {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `kinbrain-otp/${params.id}`,
      },
      body: JSON.stringify(payload),
    };
    const response = await (doFetch
      ? doFetch("https://api.resend.com/emails", init)
      : fetch("https://api.resend.com/emails", init));

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.error(
        JSON.stringify({
          message: "resend otp send failed",
          status: response.status,
          body: body.slice(0, 500),
        })
      );
      throw new Error(`Resend API error (${response.status})`);
    }
  }
}
