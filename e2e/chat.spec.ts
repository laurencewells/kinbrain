import { expect, test, type Page } from "@playwright/test";
import { calls, openApp, resetMock, signIn, typeInto } from "./helpers";
import {
  CHAT_COMMITTED_SUMMARY,
  CHAT_REPLY,
  CHAT_UNDO_ID,
  GREETING,
  STAGED_ACTION_ID,
  STAGED_ACTION_SUMMARY,
} from "./mock/state";

// Flutter merges the card's texts into one group named "Awaiting approval <summary>".
const card = (page: Page) =>
  page.getByRole("group", { name: new RegExp(`^Awaiting approval ${STAGED_ACTION_SUMMARY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) });

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await signIn(page);
});

test("sending a message shows the reply and posts {text}", async ({ page, request }) => {
  await expect(page.getByText(GREETING)).toBeVisible();
  await typeInto(page, "Message Kinbrain", "Add oat milk to the shopping list");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  await expect(page.getByText(CHAT_REPLY)).toBeVisible();
  const log = await calls(request);
  const sent = log.filter((c) => c.method === "POST" && c.path === "/api/mobile/chat/message");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toEqual({ text: "Add oat milk to the shopping list" });
});

test("Undo reverts the saved change", async ({ page, request }) => {
  await typeInto(page, "Message Kinbrain", "Add oat milk");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(CHAT_COMMITTED_SUMMARY, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();

  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  const log = await calls(request);
  expect(log).toContainEqual(
    expect.objectContaining({ method: "POST", path: `/api/mobile/chat/undo/${CHAT_UNDO_ID}` }),
  );
});

test("Confirm on a staged action approves it and removes the card", async ({ page, request }) => {
  await expect(card(page)).toBeVisible();

  await page.getByRole("button", { name: "Confirm" }).click();

  await expect(card(page)).toHaveCount(0);
  const log = await calls(request);
  expect(log).toContainEqual(
    expect.objectContaining({ method: "POST", path: `/api/mobile/chat/actions/${STAGED_ACTION_ID}/confirm` }),
  );
});

test("a staged action shows exactly what confirming would add", async ({ page }) => {
  await expect(card(page)).toBeVisible();
  await expect(page.getByText(/Add: Science Museum trip/)).toBeVisible();
  await expect(page.getByText(/Add: Return the consent form/)).toBeVisible();
});

test("a failed send keeps the message and Retry sends it", async ({ page, request }) => {
  await request.post("/__test/fail", { data: { path: "/api/mobile/chat/message", status: 0 } });
  await typeInto(page, "Message Kinbrain", "Add oat milk");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/Not sent/)).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(CHAT_REPLY)).toBeVisible();
});

test("Ignore on a staged action dismisses it and removes the card", async ({ page, request }) => {
  await expect(card(page)).toBeVisible();

  await page.getByRole("button", { name: "Ignore" }).click();

  await expect(card(page)).toHaveCount(0);
  const log = await calls(request);
  expect(log).toContainEqual(
    expect.objectContaining({ method: "POST", path: `/api/mobile/chat/actions/${STAGED_ACTION_ID}/ignore` }),
  );
});

test("Clear empties the conversation after confirming", async ({ page, request }) => {
  await expect(page.getByText(GREETING)).toBeVisible();

  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("Clear chat?")).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  await expect(page.getByText(GREETING)).toHaveCount(0);
  await expect(page.getByText(/Ask Kinbrain anything about your family/)).toBeVisible();
  const log = await calls(request);
  expect(log).toContainEqual(expect.objectContaining({ method: "POST", path: "/api/mobile/chat/clear" }));
});
