import { env, reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import type { EmailSender, OtpEmailParams } from "../src/email/resend";
import { putPortalUser } from "../src/security/routing";
import type { ShoppingHistoryItem, ShoppingItem } from "../src/shopping/types";

class CaptureEmailSender implements EmailSender {
  lastCode = "";
  async sendOtp(params: OtpEmailParams): Promise<void> {
    this.lastCode = params.code;
  }
}

afterEach(async () => {
  await reset();
});

async function setup() {
  const familyId = `mob_shop_${crypto.randomUUID().slice(0, 8)}`;
  const email = `${familyId}@example.com`;
  await putPortalUser(env, { email, familyId, role: "member", status: "active" });
  const emailSender = new CaptureEmailSender();
  const app = createApp({ mobileEmailSender: emailSender, disableQueue: true });
  const testEnv = { ...env };

  const post = (path: string, body: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      testEnv
    );

  await post("/api/mobile/auth/request-code", { email });
  const verify = await post("/api/mobile/auth/verify-code", {
    email,
    code: emailSender.lastCode,
  });
  const { token } = (await verify.json()) as { token: string };

  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      testEnv
    );

  const unauthCall = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`https://kinbrain.example.com/api/mobile${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      testEnv
    );

  const stub = env.KINBRAIN_DO.get(env.KINBRAIN_DO.idFromName(familyId));
  return { call, unauthCall, stub, email };
}

describe("Mobile & Portal Shopping API (/api/mobile/shopping*)", () => {
  it("returns 401 when unauthenticated", async () => {
    const { unauthCall } = await setup();

    const getRes = await unauthCall("GET", "/shopping");
    expect(getRes.status).toBe(401);

    const postRes = await unauthCall("POST", "/shopping", { name: "Whole milk" });
    expect(postRes.status).toBe(401);
  });

  it("creates an item via POST /shopping, returns 400 on invalid name, and lists it in open & history via GET /shopping", async () => {
    const { call } = await setup();

    const emptyRes = await call("POST", "/shopping", { name: "   " });
    expect(emptyRes.status).toBe(400);

    const punctRes = await call("POST", "/shopping", { name: "!!!" });
    expect(punctRes.status).toBe(400);

    const badCatRes = await call("POST", "/shopping", {
      name: "Whole milk",
      category: "invalid_aisle",
    });
    expect(badCatRes.status).toBe(400);

    const createRes = await call("POST", "/shopping", {
      name: "Whole milk",
      quantity: "2L",
    });
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      ok: boolean;
      item: ShoppingItem;
      action: string;
    };
    expect(createdJson.ok).toBe(true);
    expect(createdJson.action).toBe("created");
    expect(createdJson.item.category).toBe("dairy");
    expect(createdJson.item.name).toBe("Whole milk");
    expect(createdJson.item.quantity).toBe("2L");
    expect(createdJson.item.status).toBe("open");

    const listRes = await call("GET", "/shopping");
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      open: ShoppingItem[];
      bought: ShoppingItem[];
      history: ShoppingHistoryItem[];
    };
    expect(listJson.open).toHaveLength(1);
    expect(listJson.open[0]!.id).toBe(createdJson.item.id);
    expect(listJson.bought).toHaveLength(0);
    expect(
      listJson.history.some((h) => h.normalized_name === "whole milk")
    ).toBe(true);
  });

  it("updates status, category, quantity, notes via PATCH /shopping/:id and returns 404 or 409 appropriately", async () => {
    const { call } = await setup();

    const milkRes = await call("POST", "/shopping", {
      name: "Whole milk",
      quantity: "2L",
    });
    const milkJson = (await milkRes.json()) as { item: ShoppingItem };

    const breadRes = await call("POST", "/shopping", {
      name: "Bread",
    });
    const breadJson = (await breadRes.json()) as { item: ShoppingItem };

    const patchRes = await call(
      "PATCH",
      `/shopping/${encodeURIComponent(milkJson.item.id)}`,
      {
        status: "bought",
        category: "drinks",
        quantity: "4L",
        notes: "Semi-skimmed if out",
      }
    );
    expect(patchRes.status).toBe(200);
    const patchedJson = (await patchRes.json()) as {
      ok: boolean;
      item: ShoppingItem;
    };
    expect(patchedJson.ok).toBe(true);
    expect(patchedJson.item.status).toBe("bought");
    expect(patchedJson.item.category).toBe("drinks");
    expect(patchedJson.item.quantity).toBe("4L");
    expect(patchedJson.item.notes).toBe("Semi-skimmed if out");
    expect(patchedJson.item.bought_at).not.toBeNull();

    const unknownRes = await call("PATCH", "/shopping/shop:does-not-exist", {
      status: "bought",
    });
    expect(unknownRes.status).toBe(404);

    const conflictRes = await call(
      "PATCH",
      `/shopping/${encodeURIComponent(breadJson.item.id)}`,
      { name: "Whole milk" }
    );
    expect(conflictRes.status).toBe(409);

    const invalidRenameRes = await call(
      "PATCH",
      `/shopping/${encodeURIComponent(breadJson.item.id)}`,
      { name: "!!!" }
    );
    expect(invalidRenameRes.status).toBe(400);
  });

  it("clears bought items via POST /shopping/clear-bought while preserving history", async () => {
    const { call } = await setup();

    const milkRes = await call("POST", "/shopping", {
      name: "Whole milk",
      quantity: "2L",
    });
    const milkJson = (await milkRes.json()) as { item: ShoppingItem };
    await call("POST", "/shopping", { name: "Sourdough bread" });

    const buyRes = await call(
      "PATCH",
      `/shopping/${encodeURIComponent(milkJson.item.id)}`,
      { status: "bought" }
    );
    expect(buyRes.status).toBe(200);

    const clearRes = await call("POST", "/shopping/clear-bought");
    expect(clearRes.status).toBe(200);
    expect(await clearRes.json()).toEqual({ deletedCount: 1 });

    const listRes = await call("GET", "/shopping");
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      open: ShoppingItem[];
      bought: ShoppingItem[];
      history: ShoppingHistoryItem[];
    };
    expect(listJson.bought).toHaveLength(0);
    expect(listJson.open).toHaveLength(1);
    expect(listJson.open[0]!.name).toBe("Sourdough bread");
    const milkHist = listJson.history.find(
      (h) => h.normalized_name === "whole milk"
    );
    expect(milkHist).toBeDefined();
    expect(milkHist!.buy_count).toBeGreaterThanOrEqual(1);
  });

  it("deletes an item via DELETE /shopping/:id and returns 404 on second delete", async () => {
    const { call } = await setup();

    const createdRes = await call("POST", "/shopping", { name: "Bananas" });
    const createdJson = (await createdRes.json()) as { item: ShoppingItem };

    const del1 = await call(
      "DELETE",
      `/shopping/${encodeURIComponent(createdJson.item.id)}`
    );
    expect(del1.status).toBe(200);
    expect(await del1.json()).toEqual({ deleted: true });

    const del2 = await call(
      "DELETE",
      `/shopping/${encodeURIComponent(createdJson.item.id)}`
    );
    expect(del2.status).toBe(404);
  });
});
