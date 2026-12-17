import type { EmailSender, OtpEmailParams } from "./resend";

/**
 * Local-only sign-in: writes each code to the server log instead of emailing
 * it, for a household running Kinbrain on its own machine with no email
 * service. Switched on only by `SIGNIN_CODE_DELIVERY="console"`.
 */
export class ConsoleEmailSender implements EmailSender {
  async sendOtp(params: OtpEmailParams): Promise<void> {
    console.warn(
      "Local sign-in mode: sign-in codes are printed to this log, not emailed (SIGNIN_CODE_DELIVERY=console)."
    );
    console.log(
      `Sign-in code for ${params.to}: ${params.code} (expires in ${params.expiresMinutes} minutes)`
    );
  }
}
