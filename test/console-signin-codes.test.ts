import { createExecutionContext, reset, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { putPortalUser } from "../src/security/routing";

const baseEnv: KinbrainEnv = env;

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

async function call(e: KinbrainEnv, path: string, body: unknown) {
  const app = createApp({ disableQueue: true });
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(`http://localhost:8787/api/mobile/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    e,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return res;
}

function loggedLines(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((args: unknown[]) => args.map(String).join(" "));
}

describe("sign-in codes printed to the server log (local mode)", () => {
  const consoleEnv = { ...baseEnv, SIGNIN_CODE_DELIVERY: "console", RESEND_API_KEY: undefined } as unknown as KinbrainEnv;

  it("prints the code to the server log, never in the response, and the code signs in", async () => {
    await putPortalUser(consoleEnv, { email: "viv@example.com", familyId: "home", role: "admin", status: "active" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await call(consoleEnv, "request-code", { email: "viv@example.com" });
    expect(res.status).toBe(200);
    const text = await res.text();

    const line = loggedLines(log).find((l) => l.includes("viv@example.com"));
    expect(line).toBeDefined();
    const code = /\b(\d{6})\b/.exec(line!)?.[1];
    expect(code).toBeDefined();
    expect(text).not.toContain(code!);
    expect(loggedLines(warn).some((l) => /sign-in codes are printed/i.test(l))).toBe(true);

    const verify = await call(consoleEnv, "verify-code", { email: "viv@example.com", code });
    expect(verify.status).toBe(200);
  });

  it("stays invite-only: an unknown email gets no code", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await call(consoleEnv, "request-code", { email: "stranger@example.com" });
    expect(res.status).toBe(200);
    expect(loggedLines(log).some((l) => l.includes("stranger@example.com"))).toBe(false);
  });

  it("is off unless set: without email configured, sign-in fails instead of printing codes", async () => {
    const noEmail = { ...baseEnv, RESEND_API_KEY: undefined } as unknown as KinbrainEnv;
    await putPortalUser(noEmail, { email: "viv@example.com", familyId: "home", role: "admin", status: "active" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(noEmail, "request-code", { email: "viv@example.com" });
    expect(res.status).toBe(503);
    expect(loggedLines(log).some((l) => /\b\d{6}\b/.test(l) && l.includes("viv@example.com"))).toBe(false);
  });
});
