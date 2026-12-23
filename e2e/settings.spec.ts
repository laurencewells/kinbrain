import { expect, test } from "@playwright/test";
import { calls, openApp, resetMock, signIn } from "./helpers";
import { BRIEFING_PREVIEW } from "./mock/state";

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await signIn(page);
  await page.getByRole("button", { name: "Household & Account" }).click();
  await expect(page.getByRole("group", { name: "Daily briefing preview" })).toBeVisible();
});

test("the briefing Preview shows the server's preview text", async ({ page }) => {
  await page.getByRole("button", { name: "Preview" }).click();

  // Labelled with the text itself (SelectableText alone reaches screen readers as an empty box).
  await expect(page.getByRole("group", { name: /Daily briefing preview Good morning Tessa\./ })).toBeVisible();
  await expect(page.getByRole("group", { name: /car insurance renews in 9 days/ })).toBeVisible();
  await expect(page.getByText("No briefing items for today.")).toHaveCount(0);
});

test("Copy link copies the calendar subscribe link", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await expect(page.getByRole("group", { name: /^Sync to your calendar/ })).toBeVisible();
  await page.getByRole("button", { name: "Copy link" }).click();

  await expect(page.getByText("Calendar link copied").first()).toBeVisible();
  const log = await calls(request);
  expect(log).toContainEqual(expect.objectContaining({ method: "GET", path: "/api/mobile/calendar/feeds" }));
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^http:\/\/localhost:8790\/calendar\/.+\.ics$/);
});

test("a member sees no Household entry and no approval-mode control", async ({ page }) => {
  await expect(page.getByText(/Signed in as/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Household\b.*People, invites and settings/ })).toHaveCount(0);
  await expect(page.getByText("People, invites and settings")).toHaveCount(0);
  await expect(page.getByText(/approval/i)).toHaveCount(0);
});
