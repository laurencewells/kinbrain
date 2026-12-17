import { expect, test } from "@playwright/test";
import { calls, openApp, resetMock, signIn } from "./helpers";
import { GREETING } from "./mock/state";

test.beforeEach(async ({ request }) => {
  await resetMock(request, "member");
});

test("signs in with an emailed code and lands on Chat", async ({ page, request }) => {
  await openApp(page);

  // Flutter joins the card's texts into one node: "Kinbrain The shared second brain ...".
  await expect(page.getByText(/^Kinbrain\b/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email address" })).toBeVisible();

  await signIn(page);

  await expect(page.getByText(GREETING)).toBeVisible();

  const log = await calls(request);
  expect(log).toContainEqual(
    expect.objectContaining({
      method: "POST",
      path: "/api/mobile/auth/verify-code",
      body: expect.objectContaining({ email: "sarah@example.com", code: "123456" }),
    }),
  );
});
