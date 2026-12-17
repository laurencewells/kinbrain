import { expect, test, type Page } from "@playwright/test";
import { calls, enableSemantics, openApp, openHousehold, resetMock, signIn, typeInto } from "./helpers";

async function openPeople(page: Page) {
  await page.getByRole("button", { name: /^People\b.*Members, invites and web sign-ins/ }).click();
  await expect(page.getByRole("button", { name: "Add someone" })).toBeVisible();
}

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "admin");
  await openApp(page);
  await signIn(page);
  await openHousehold(page);
});

test("People shows one card per person with their chats and sign-ins", async ({ page }) => {
  await openPeople(page);
  await expect(page.getByRole("group", { name: /^Telegram\s+Admin/ })).toBeVisible();
  await expect(page.getByRole("group", { name: /^Telegram\s+Member/ })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Active: Ella" })).toBeVisible();
  await expect(page.getByRole("group", { name: /^JOIN-7KQ2XD\s+member/ })).toBeVisible();
  await expect(page.getByText(/^sarah@example\.com\s+App sign-in/)).toBeVisible();
  // Rows with a Remove button are exposed by Flutter as labelled groups, not plain text.
  await expect(page.getByRole("group", { name: /^sam@example\.com\s+App sign-in/ })).toBeVisible();
  await expect(page.getByRole("group", { name: /Not linked to a person/ })).toHaveCount(1);
});

test("Edit links a chat to a person and sets the email", async ({ page, request }) => {
  await openPeople(page);
  await page.getByRole("button", { name: "Actions for Ella" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await typeInto(page, "Email (links their app sign-in)", "jean@example.com");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  const patch = (await calls(request)).find((c) => c.method === "PATCH");
  expect(patch?.path).toBe("/api/mobile/members/telegram%3A222222");
  expect(patch?.body).toEqual({
    label: "Ella",
    role: "child",
    personId: "person:ella",
    email: "jean@example.com",
  });
});

test("Add someone with an invite code shows the code and Copy", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openPeople(page);
  await page.getByRole("button", { name: "Add someone" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await typeInto(page, "Name", "Nina Ng");
  await typeInto(page, "Email", "nina@example.com");
  await dialog.getByRole("button", { name: /Role/ }).click();
  await page.getByRole("menuitem", { name: "child" }).click();
  await dialog.getByRole("checkbox", { name: /chat invite code/ }).click();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  const codeDialog = page.getByRole("alertdialog");
  await expect(codeDialog.getByText(/^JOIN-\d{6}$/)).toBeVisible();
  const log = await calls(request);
  const add = log.find((c) => c.method === "POST" && c.path === "/api/mobile/members/add");
  expect(add?.body).toMatchObject({
    name: "Nina Ng",
    email: "nina@example.com",
    role: "child",
    generateTelegramInvite: true,
  });
  await expect(codeDialog.getByRole("button", { name: "Copy" })).toBeVisible();
  await codeDialog.getByRole("button", { name: "Copy" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^JOIN-\d{6}$/);
  // Copy closes the dialog; the new invite is listed.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("toggling a member off revokes them, and it survives a reload", async ({ page, request }) => {
  await openPeople(page);
  const sam = page.getByRole("switch", { name: "Active: Sam" });
  await expect(sam).toBeChecked();
  await sam.click();
  await expect(page.getByText("Pause Sam?")).toBeVisible();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(sam).not.toBeChecked();
  const log = await calls(request);
  const status = log.find((c) => c.path === "/api/mobile/members/status");
  expect(status?.body).toEqual({ routingKey: "telegram:333333", status: "revoked" });

  await page.reload();
  await enableSemantics(page);
  await openHousehold(page);
  await openPeople(page);
  await expect(page.getByRole("switch", { name: "Active: Sam" })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Active: Sarah" })).toBeChecked();
});

test("changing a role sends PATCH with the role", async ({ page, request }) => {
  await openPeople(page);
  await page.getByRole("button", { name: "Actions for Sam" }).click();
  await page.getByRole("menuitem", { name: "Make admin" }).click();
  await expect(page.getByRole("group", { name: /^Telegram\s+Admin/ }).nth(1)).toBeVisible();
  const log = await calls(request);
  const patch = log.find((c) => c.method === "PATCH");
  expect(patch?.path).toBe("/api/mobile/members/telegram%3A333333");
  expect(patch?.body).toEqual({ role: "admin" });
});

test("removing a member asks first: Keep does nothing, Remove deletes", async ({ page, request }) => {
  await openPeople(page);
  await page.getByRole("button", { name: "Actions for Sam" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("Remove Sam?")).toBeVisible();
  await dialog.getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("group", { name: /^Sam\s/ })).toBeVisible();
  expect((await calls(request)).filter((c) => c.method === "DELETE")).toHaveLength(0);

  await page.getByRole("button", { name: "Actions for Sam" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("group", { name: /^Sam\s/ })).toHaveCount(0);
  const del = (await calls(request)).find((c) => c.method === "DELETE");
  expect(del?.path).toBe("/api/mobile/members/telegram%3A333333");
});

test("a new invite code is shown, and a pending invite can be cancelled", async ({ page, request }) => {
  await openPeople(page);
  await page.getByRole("button", { name: "New invite code" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Create" }).click();
  const codeDialog = page.getByRole("alertdialog");
  await expect(codeDialog.getByText(/^JOIN-\d{6}$/)).toBeVisible();
  const invite = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/invites");
  expect(invite?.body).toEqual({ role: "member" });
  await codeDialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("group", { name: /^JOIN-\d{6}/ })).toBeVisible();

  const seeded = page.getByRole("group", { name: /^JOIN-7KQ2XD/ });
  await seeded.getByRole("button", { name: "Cancel" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("Cancel invite?")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel invite" }).click();
  await expect(page.getByRole("group", { name: /^JOIN-7KQ2XD/ })).toHaveCount(0);
  const del = (await calls(request)).find((c) => c.method === "DELETE");
  expect(del?.path).toBe("/api/mobile/invites/JOIN-7KQ2XD");
});
