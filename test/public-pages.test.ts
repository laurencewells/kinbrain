import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, resolveAppName } from "../src/brand";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";
import { createOpsApp } from "../src/ops/index";

const testEnv: KinbrainEnv = env;

describe("env-driven branding and public pages", () => {
  async function page(path: string, e: KinbrainEnv = testEnv) {
    const res = await createApp().fetch(
      new Request(`https://kinbrain.example.com${path}`),
      e
    );
    expect(res.status).toBe(200);
    return res.text();
  }

  it("stays private by default: / redirects to /app/, /privacy & /terms 404, and robots.txt blocks crawlers", async () => {
    const privateEnv: KinbrainEnv = { ...testEnv, PUBLIC_LANDING: undefined };
    const rootRes = await createApp().fetch(
      new Request("https://kinbrain.example.com/"),
      privateEnv
    );
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get("location")).toBe("/app/");
    expect(rootRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    const privRes = await createApp().fetch(
      new Request("https://kinbrain.example.com/privacy"),
      privateEnv
    );
    expect(privRes.status).toBe(404);

    const termsRes = await createApp().fetch(
      new Request("https://kinbrain.example.com/terms"),
      privateEnv
    );
    expect(termsRes.status).toBe(404);

    const robotsRes = await createApp().fetch(
      new Request("https://kinbrain.example.com/robots.txt"),
      privateEnv
    );
    expect(robotsRes.status).toBe(200);
    expect(await robotsRes.text()).toContain("Disallow: /");
  });

  it("defaults to Kinbrain and contains no private domain or beta waitlist when PUBLIC_LANDING=true", async () => {
    expect(resolveAppName({ APP_NAME: undefined })).toBe(DEFAULT_APP_NAME);
    const home = await page("/", {
      ...testEnv,
      APP_NAME: undefined,
      PUBLIC_LANDING: "true",
    });
    expect(home).toMatch(/<title>[^<]*Kinbrain[^<]*<\/title>/);
    expect(home).toContain('href="/app/"');
    expect(home).toContain("/img/shot-chat-light.png");
    expect(home).not.toContain("Hearth");
    expect(home).not.toContain("/beta");
  });

  it("lets a private deployment override APP_NAME and OPERATOR_NAME via env vars when PUBLIC_LANDING=true", async () => {
    const customEnv: KinbrainEnv = {
      ...testEnv,
      APP_NAME: "Hearth",
      OPERATOR_NAME: "The Hartleys",
      PUBLIC_LANDING: "true",
    };
    const home = await page("/", customEnv);
    expect(home).toMatch(/<title>[^<]*Hearth[^<]*<\/title>/);
    expect(home).not.toContain("Kinbrain");

    const privacy = await page("/privacy", customEnv);
    expect(privacy).toContain("Hearth");
    expect(privacy).toContain("The Hartleys");

    const terms = await page("/terms", customEnv);
    expect(terms).toContain("Hearth");
    expect(terms).toContain("The Hartleys");

    const opsHtml = await createOpsApp().fetch(
      new Request("https://ops.example.com/"),
      customEnv
    );
    expect(opsHtml.status).toBe(200);
    expect(await opsHtml.text()).toContain("Hearth Host Console");
  });

  it("no longer serves /beta or /ops/api/beta", async () => {
    const betaRes = await createApp().fetch(
      new Request("https://kinbrain.example.com/beta", { method: "POST" }),
      testEnv
    );
    expect(betaRes.status).toBe(404);

    const opsBetaRes = await createOpsApp().fetch(
      new Request("https://ops.example.com/ops/api/beta", {
        headers: { Authorization: "Bearer test-verify-token" },
      }),
      testEnv
    );
    expect(opsBetaRes.status).toBe(404);
  });
});
