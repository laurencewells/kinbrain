import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KinbrainEnv } from "../src/env";
import { createApp } from "../src/index";

/** The Worker serves the Flutter web build at /app/; the old HTML portal and its JSON API are gone. */
const app = createApp();
const testEnv: KinbrainEnv = env;
const fetchApp = (url: string, init?: RequestInit) => app.fetch(new Request(url, init), testEnv);

beforeEach(async () => {});

afterEach(async () => {
  await reset();
});

describe("web app serving", () => {
  it("redirects /app to /app/", async () => {
    const res = await fetchApp("https://kinbrain.example.com/app");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/app/");
  });

  it("no longer serves the old portal API", async () => {
    const res = await fetchApp("https://kinbrain.example.com/api/family/me");
    expect(res.status).toBe(404);
  });

  it("redirects / to /app/ by default and serves the landing page when PUBLIC_LANDING=true", async () => {
    const privateRes = await fetchApp("https://kinbrain.example.com/");
    expect(privateRes.status).toBe(302);
    expect(privateRes.headers.get("location")).toBe("/app/");

    const publicRes = await app.fetch(new Request("https://kinbrain.example.com/"), {
      ...testEnv,
      PUBLIC_LANDING: "true",
    });
    expect(publicRes.status).toBe(200);
    expect(await publicRes.text()).toContain('href="/app/"');
  });

  it("/app/ goes to the assets binding (not the old HTML portal)", async () => {
    const res = await fetchApp("https://kinbrain.example.com/app/");
    const body = await res.text();
    expect(body).not.toContain("Family Portal");
    // Served by ASSETS: 200 once `npm run build:web` has run, 404 before. Never a 500
    // (asset responses have immutable headers that the Worker's middleware must not touch).
    expect([200, 404]).toContain(res.status);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    // index.html uses <base href="/app/">, so base-uri must allow 'self'.
    expect(res.headers.get("content-security-policy")).toContain("base-uri 'self'");
  });

  it("answers 503 when the ASSETS binding is absent", async () => {
    const noAssets = { ...testEnv, ASSETS: undefined } as unknown as KinbrainEnv;
    const res = await app.fetch(new Request("https://kinbrain.example.com/app/"), noAssets);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("npm run build:web");
  });
});
