import { expect, test } from "@playwright/test";
import { calls, goTab, openApp, resetMock, signIn, typeInto } from "./helpers";

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "admin");
  await openApp(page);
  await signIn(page);
});

test("reports a calendar entry from its sheet and reviews it in Reported mistakes", async ({ page, request }) => {
  await goTab(page, "Calendar");
  await page.getByRole("button", { name: /^Ella's swimming 5:00 PM–6:00 PM/ }).click();
  await page.getByRole("button", { name: "Report a mistake" }).click();
  await page.getByRole("button", { name: "Wrong date/time" }).or(page.getByRole("checkbox", { name: "Wrong date/time" })).first().click();
  await typeInto(page, "Anything else? (optional)", "It moved to Thursdays");
  await page.getByRole("button", { name: "Send report" }).click();
  // The live region announces it too, so the text appears twice.
  await expect(page.getByText("Thanks — noted for review.").first()).toBeVisible();

  const posts = (await calls(request)).filter((c) => c.method === "POST" && c.path === "/api/mobile/mistakes");
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toMatchObject({
    source: "app_event",
    targetKind: "event",
    reason: "wrong_date",
    comment: "It moved to Thursdays",
  });

  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Household & Account" }).click();
  await page.getByRole("button", { name: /^Reported mistakes\b/ }).click();
  await expect(page.getByRole("button", { name: /Ella's swimming/ })).toBeVisible();
  await page.getByRole("button", { name: /Ella's swimming/ }).click();
  await page.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(page.getByText("Nothing to review")).toBeVisible();
});
