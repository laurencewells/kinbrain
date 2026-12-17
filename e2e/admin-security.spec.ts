import { expect, test, type Page } from "@playwright/test";
import { calls, failNext, openApp, openHousehold, resetMock, signIn, chatInput } from "./helpers";
import { FAMILY_ID } from "./mock/state";

async function openSecurity(page: Page) {
  await page.getByRole("button", { name: /^Security\b/ }).click();
  await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();
  await expect(page.getByRole("group", { name: /Active key version: 2/ })).toBeVisible();
}

/** Opens a danger dialog and returns it with its confirmation box and go button. */
async function openDanger(page: Page, trigger: string, title: string, go: string) {
  await page.getByRole("button", { name: trigger, exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText(title)).toBeVisible();
  // The dialog shows the household ID the user has to type.
  await expect(dialog.getByText(FAMILY_ID, { exact: true })).toBeVisible();
  return {
    dialog,
    goButton: dialog.getByRole("button", { name: go, exact: true }),
    async type(text: string) {
      const box = dialog.getByRole("textbox");
      await box.click();
      const focused = page.locator("input:focus, textarea:focus");
      await expect(focused).toHaveCount(1);
      await focused.fill(text);
    },
  };
}

const post = async (request: Parameters<typeof calls>[0], path: string) =>
  (await calls(request)).filter((c) => c.method === "POST" && c.path === `/api/mobile/${path}`);

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "admin");
  await openApp(page);
  await signIn(page);
  await openHousehold(page);
  await openSecurity(page);
});

test("Vault card shows the key version and file counts", async ({ page }) => {
  await expect(page.getByRole("group", { name: /Active key version: 2/ })).toBeVisible();
  await expect(page.getByRole("group", { name: /Encrypted files: 14/ })).toBeVisible();
  await expect(page.getByRole("group", { name: /Legacy unencrypted files: 3/ })).toBeVisible();
  await expect(page.getByRole("group", { name: /Shredded files: 0/ })).toBeVisible();
});

test("Rotate key: Keep does nothing; confirm posts and the version moves on", async ({ page, request }) => {
  await page.getByRole("button", { name: "Rotate key", exact: true }).click();
  let confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText("Rotate key?")).toBeVisible();
  await expect(confirm.getByText(/existing files are re-encrypted/)).toBeVisible();
  await confirm.getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect(await post(request, "security/rotate-key")).toHaveLength(0);

  await page.getByRole("button", { name: "Rotate key", exact: true }).click();
  confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Rotate", exact: true }).click();
  await expect(page.getByText("Key rotated.").first()).toBeVisible();
  await expect(page.getByRole("group", { name: /Active key version: 3/ })).toBeVisible();
  expect(await post(request, "security/rotate-key")).toHaveLength(1);
});

test("Encrypt older files: confirm posts migrate-r2 and legacy count drops", async ({ page, request }) => {
  await page.getByRole("button", { name: "Encrypt older files", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText("Encrypt older files?")).toBeVisible();
  await confirm.getByRole("button", { name: "Encrypt", exact: true }).click();
  await expect(page.getByText("Older files encrypted.").first()).toBeVisible();
  await expect(page.getByRole("group", { name: /Legacy unencrypted files: 0/ })).toBeVisible();
  expect(await post(request, "security/migrate-r2")).toHaveLength(1);
});

test("Shred: disabled until the exact household ID; wrong case stays disabled; spaces are trimmed; stays signed in", async ({ page, request }) => {
  const d = await openDanger(page, "Shred all files", "Shred all files?", "Shred all files");
  await expect(d.goButton).toBeDisabled();

  // Each bad value follows the valid one, so disabled is a real enabled -> disabled change.
  for (const bad of ["hartle", FAMILY_ID.toUpperCase(), `SHRED ${FAMILY_ID}`]) {
    await d.type(` ${FAMILY_ID} `);
    await expect(d.goButton).toBeEnabled();
    await d.type(bad);
    await expect(d.goButton).toBeDisabled();
  }

  await d.type(` ${FAMILY_ID} `);
  await expect(d.goButton).toBeEnabled();
  expect(await post(request, "security/shred-files")).toHaveLength(0);

  await d.goButton.click();
  await expect(page.getByText("Files shredded.").first()).toBeVisible();
  const shred = await post(request, "security/shred-files");
  expect(shred).toHaveLength(1);
  expect(shred[0]!.body).toEqual({ confirm: `SHRED ${FAMILY_ID}` });
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("group", { name: /Shredded files: 17/ })).toBeVisible();
  // Still signed in, still on Security.
  await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email address" })).toHaveCount(0);
});

test("Shred: Cancel sends nothing", async ({ page, request }) => {
  const d = await openDanger(page, "Shred all files", "Shred all files?", "Shred all files");
  await d.type(FAMILY_ID);
  await expect(d.goButton).toBeEnabled();
  await d.dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect(await post(request, "security/shred-files")).toHaveLength(0);
});

test("Wipe: same gating; success sends WIPE <id>, lands on login, and Back/reload cannot reach the household", async ({ page, request }) => {
  const d = await openDanger(page, "Wipe household", "Wipe household?", "Wipe household");
  await expect(d.goButton).toBeDisabled();
  for (const bad of [FAMILY_ID.toUpperCase(), `WIPE ${FAMILY_ID}`, FAMILY_ID.slice(0, -1)]) {
    await d.type(` ${FAMILY_ID} `);
    await expect(d.goButton).toBeEnabled();
    await d.type(bad);
    await expect(d.goButton).toBeDisabled();
  }
  expect(await post(request, "security/wipe-household")).toHaveLength(0);

  await d.type(` ${FAMILY_ID} `);
  await expect(d.goButton).toBeEnabled();
  await d.goButton.click();

  const emailBox = page.getByRole("textbox", { name: "Email address" });
  await expect(emailBox).toBeVisible();
  const wipe = await post(request, "security/wipe-household");
  expect(wipe).toHaveLength(1);
  expect(wipe[0]!.body).toEqual({ confirm: `WIPE ${FAMILY_ID}` });
  await expect(page.getByRole("heading", { name: "Security" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Household" })).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // Browser Back must not bring an admin screen back.
  // The app has no earlier history entry, so Back leaves it (about:blank).
  await page.goBack();
  await expect(page).toHaveURL(/^about:blank$|\/app\//);

  // Re-opening the app: the session is gone, so it shows login and no admin screen.
  await openApp(page);
  await expect(page.getByRole("heading", { name: "Security" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Household" })).toHaveCount(0);
  await expect(page.getByText("Active key version")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Email address" })).toBeVisible();
  await expect(chatInput(page)).toHaveCount(0);
});

test("Wipe that fails shows the error and stays signed in", async ({ page, request }) => {
  const d = await openDanger(page, "Wipe household", "Wipe household?", "Wipe household");
  await d.type(FAMILY_ID);
  await expect(d.goButton).toBeEnabled();
  await failNext(request, "security/wipe-household", 500, "Wipe failed on the server.", "POST");
  await d.goButton.click();

  await expect(d.dialog.getByText(/Wipe failed on the server\./)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email address" })).toHaveCount(0);
  // Dialog is still up and Cancel returns to Security, still signed in.
  await d.dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();
  await expect(page.getByRole("group", { name: /Active key version: 2/ })).toBeVisible();
  expect(await post(request, "security/wipe-household")).toHaveLength(1);

  // The session still works after a reload.
  await openApp(page);
  await expect(chatInput(page)).toBeVisible();
});
