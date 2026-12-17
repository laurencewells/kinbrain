import type { EmailSender, OtpEmailParams } from "../../src/email/resend";
import type { KinbrainEnv } from "../../src/env";
import { createApp } from "../../src/index";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

/**
 * Signs `email` in through the real app sign-in flow (`/api/mobile/auth/request-code`
 * then `/verify-code`) and returns the `kinbrain_mob_` Bearer token. The email must
 * already be a portal user. The session lives in `USER_ROUTING` KV, so the token
 * works with any `createApp()` instance on the same env.
 */
export async function signInMobile(testEnv: KinbrainEnv, email: string): Promise<string> {
  const emailSender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });
  const post = (path: string, body: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      testEnv
    );
  const requested = await post("/request-code", { email });
  if (requested.status !== 200 || !emailSender.lastCode) {
    throw new Error(`request-code for ${email} failed (${requested.status}): is it a portal user?`);
  }
  const verified = await post("/verify-code", { email, code: emailSender.lastCode });
  if (verified.status !== 200) {
    throw new Error(`verify-code for ${email} failed (${verified.status})`);
  }
  return ((await verified.json()) as { token: string }).token;
}

/** JSON request headers carrying a fresh mobile Bearer session for `email`. */
export async function mobileSessionHeaders(
  testEnv: KinbrainEnv,
  email: string
): Promise<Record<string, string>> {
  return {
    Authorization: `Bearer ${await signInMobile(testEnv, email)}`,
    "Content-Type": "application/json",
  };
}
