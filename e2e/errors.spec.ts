import { expect, test } from "@playwright/test";
import { calls, clickBarrier, failNext, goTab, openApp, resetMock, signIn, typeInto } from "./helpers";

const OFFLINE = "Can't reach Kinbrain. Check your connection and try again.";

test("network failure on the to-do list shows the friendly message, and Retry recovers (desktop)", async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await failNext(request, "todos", 0, undefined, "GET");
  await signIn(page);
  await goTab(page, "To-dos");

  await expect(page.getByText(OFFLINE)).toBeVisible();
  await expect(page.getByRole("button", { name: /Book MOT for the Golf/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("button", { name: /Book MOT for the Golf/ }).first()).toBeVisible();
  await expect(page.getByText(OFFLINE)).toHaveCount(0);
});

test("on a phone-width window the load error has no Retry button (pull down instead)", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await resetMock(request, "member");
  await openApp(page);
  await failNext(request, "todos", 0, undefined, "GET");
  await signIn(page);
  await goTab(page, "To-dos");

  await expect(page.getByText(OFFLINE)).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
});

test("403 on People shows the admin-only message and Retry recovers", async ({ page, request }) => {
  await resetMock(request, "admin");
  await openApp(page);
  await signIn(page);
  await failNext(request, "people", 403, "Only a household admin can do that.", "GET");
  await page.getByRole("button", { name: "Household & Account" }).click();
  await page.getByRole("button", { name: /^Household\b.*People, invites and settings/ }).click();
  await page.getByRole("button", { name: /^People\b.*Members, invites and web sign-ins/ }).click();

  await expect(page.getByText("Only a household admin can do that.")).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Only a household admin can do that.")).toHaveCount(0);
  await expect(page.getByRole("group", { name: /Sam/ }).first()).toBeVisible();
});

test("500 on to-do create shows the error in the editor and the list is unchanged", async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await signIn(page);
  await goTab(page, "To-dos");
  await page.getByRole("button", { name: "Add to-do" }).first().click();
  await typeInto(page, "What needs doing?", "Pick up the dry cleaning");
  await failNext(request, "todos", 500, "Could not save that.", "POST");
  await page.getByRole("button", { name: "Add to-do" }).last().click();

  await expect(page.getByText("Could not save that.")).toBeVisible();
  const posts = (await calls(request)).filter((c) => c.method === "POST" && c.path === "/api/mobile/todos");
  expect(posts).toHaveLength(1);
  // Still in the editor, and the field keeps what was typed.
  const field = page.getByRole("textbox", { name: "What needs doing?" });
  await field.click(); // focus so the DOM value is synced
  await expect(field).toHaveValue("Pick up the dry cleaning");

  // Dismiss the panel (barrier); the list has no new to-do and keeps the seeded ones.
  await clickBarrier(page);
  await expect(field).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Pick up the dry cleaning/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Book MOT for the Golf/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Return library books/ }).first()).toBeVisible();
});

test("500 on completing a to-do shows a snackbar and the to-do stays open", async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await signIn(page);
  await goTab(page, "To-dos");
  await failNext(request, "todos/todo%3A2/complete", 500, "Could not complete that.", "POST");
  await page.getByRole("checkbox", { name: "Complete Return library books" }).click();

  await expect(page.getByText("Could not complete that.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Return library books/ }).first()).toBeVisible();
});
