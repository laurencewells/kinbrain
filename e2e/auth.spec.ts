import { expect, test } from "@playwright/test";
import { calls, chatInput, enableSemantics, failNext, openApp, resetMock, signIn, typeInto } from "./helpers";

test.beforeEach(async ({ request }) => {
  await resetMock(request, "member");
});

const emailField = (page: import("@playwright/test").Page) =>
  page.getByRole("textbox", { name: "Email address" });

test("a wrong code shows the server's error and stays on the code step", async ({ page }) => {
  await openApp(page);
  await typeInto(page, "Email address", "tessa@example.com");
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await typeInto(page, "6-digit code", "000000");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page.getByText("Incorrect code. Check the email and try again.")).toBeVisible();
  await expect(chatInput(page)).toHaveCount(0);
});

test("reloading after sign-in stays on Chat", async ({ page }) => {
  await openApp(page);
  await signIn(page);

  await page.reload();
  await enableSemantics(page);
  await expect(chatInput(page)).toBeVisible();
  await expect(emailField(page)).toHaveCount(0);
});

test("signing out returns to login and tells the server", async ({ page, request }) => {
  await openApp(page);
  await signIn(page);

  await page.getByRole("button", { name: "Household & Account" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();

  await expect(emailField(page)).toBeVisible();
  await expect(chatInput(page)).toHaveCount(0);
  const log = await calls(request);
  expect(log.filter((c) => c.method === "POST" && c.path === "/api/mobile/auth/logout")).toHaveLength(1);
});

test("an expired session (401 on /me after reload) returns to login", async ({ page, request }) => {
  await openApp(page);
  await signIn(page);

  await failNext(request, "me", 401, "Session expired or invalid. Please sign in again.");
  await page.reload();
  await enableSemantics(page);

  await expect(emailField(page)).toBeVisible();
  await expect(chatInput(page)).toHaveCount(0);
});
