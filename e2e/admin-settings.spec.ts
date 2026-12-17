import { expect, test, type Page } from "@playwright/test";
import { calls, chatInput, enableSemantics, openApp, openHousehold, resetMock, signIn, typeInto } from "./helpers";

async function openScreen(page: Page, title: string) {
  await page.getByRole("button", { name: new RegExp(`^${title}\\b`) }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

async function back(page: Page) {
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("heading", { name: "Household" })).toBeVisible();
}

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "admin");
  await openApp(page);
  await signIn(page);
  await openHousehold(page);
});

test("Briefing: turn off to-dos and change the time; Save posts both; reopening shows them", async ({ page, request }) => {
  await openScreen(page, "Daily briefing");
  const todos = page.getByRole("switch", { name: "To-dos" });
  await expect(todos).toBeChecked();
  await expect(page.getByRole("button", { name: /^Time\s+07:30/ })).toBeVisible();

  await todos.click();
  await page.getByRole("button", { name: /^Time/ }).click();
  const picker = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await picker.getByRole("button", { name: "Switch to text input mode" }).click();
  await typeInto(page, "Hour", "8");
  await typeInto(page, "Minute", "45");
  await picker.getByRole("button", { name: "OK" }).click();
  await expect(page.getByRole("button", { name: /^Time\s+08:45/ })).toBeVisible();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  const save = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/settings/briefing");
  expect(save?.body).toMatchObject({
    briefingHour: 8,
    briefingMinute: 45,
    briefingPrefs: { includeTodos: false, includeCalendar: true },
  });

  await back(page);
  await openScreen(page, "Daily briefing");
  await expect(page.getByRole("switch", { name: "To-dos" })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Calendar" })).toBeChecked();
  await expect(page.getByRole("button", { name: /^Time\s+08:45/ })).toBeVisible();
});

test("Profile: edit and Save posts the household profile; reopening shows the new text", async ({ page, request }) => {
  await openScreen(page, "Household profile");
  const field = page.getByRole("textbox", { name: "Household profile text" });
  await field.click();
  await expect(field).toHaveValue(/Sarah, Sam and Ella \(9\) live in Millbrook/);
  const text = "We moved to Oakfield. Biscuit now has a brother, Rex.";
  await field.fill(text);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  const save = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/profile");
  expect(save?.body).toEqual({ key: "household", content: text });

  await back(page);
  await openScreen(page, "Household profile");
  const again = page.getByRole("textbox", { name: "Household profile text" });
  await again.click();
  await expect(again).toHaveValue(text);
});

test("Calendar links: create is listed with its URL; Revoke with confirm deletes it", async ({ page, request }) => {
  await openScreen(page, "Calendar links");
  await expect(page.getByRole("group", { name: /^Family calendar\s+http:\/\/localhost:8790\/calendar\/feed_family_1\.ics/ })).toBeVisible();

  await typeInto(page, "New link", "Robin's phone");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const row = page.getByRole("group", { name: /^Robin's phone/ });
  await expect(row).toBeVisible();
  await expect(page.getByRole("group", { name: /^Robin's phone\s+http:\/\/localhost:8790\/calendar\/feed_e2e_\d+\.ics/ })).toBeVisible();
  const create = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/calendar/feeds");
  expect(create?.body).toMatchObject({ label: "Robin's phone" });

  await row.getByRole("button", { name: "Revoke" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText('Revoke "Robin\'s phone"?')).toBeVisible();
  await confirm.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(page.getByRole("group", { name: /^Robin's phone/ })).toHaveCount(0);
  const del = (await calls(request)).find((c) => c.method === "DELETE" && c.path === "/api/mobile/calendar/feeds");
  expect(del?.body).toMatchObject({ token: expect.stringMatching(/^feed_e2e_/) });
  await expect(page.getByRole("group", { name: /^Family calendar/ })).toBeVisible();
});

async function pick(page: Page, field: RegExp, option: RegExp) {
  await page.getByRole("button", { name: field }).click();
  await page.getByRole("menuitem", { name: option }).click();
}

test("Records: merging A into B names both and posts the ids; merging a record with itself is blocked", async ({ page, request }) => {
  await openScreen(page, "Records upkeep");
  await expect(page.getByRole("button", { name: "Merge", exact: true })).toBeDisabled();

  // Same record on both sides: the app refuses before any request.
  await pick(page, /Duplicate/, /^Sam \(Person\)/);
  await pick(page, /^Keep/, /^Sam \(Person\)/);
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(page.getByText("Pick two different records.").first()).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect((await calls(request)).filter((c) => c.path === "/api/mobile/merge")).toHaveLength(0);

  // Two different records.
  await pick(page, /^Keep/, /^Sarah \(Person\)/);
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText("Merge records?")).toBeVisible();
  await expect(confirm.getByText(/Merge "Sam" into "Sarah"/)).toBeVisible();
  await confirm.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(page.getByText("Merged.").first()).toBeVisible();
  const merge = (await calls(request)).filter((c) => c.method === "POST" && c.path === "/api/mobile/merge");
  expect(merge).toHaveLength(1);
  expect(merge[0]!.body).toEqual({ duplicateId: "person:sam", canonicalId: "person:sarah" });
});

test("Records: Run tidy-up reports 3 suggestions", async ({ page, request }) => {
  await openScreen(page, "Records upkeep");
  await page.getByRole("button", { name: "Run tidy-up" }).click();
  await expect(page.getByText("3 suggestions sent to chat for you to confirm")).toBeVisible();
  expect((await calls(request)).some((c) => c.method === "POST" && c.path === "/api/mobile/hygiene/run")).toBe(true);
});

test("Approval mode: Relaxed posts the mode and stays selected after reload", async ({ page, request }) => {
  await openScreen(page, "Approval mode");
  const smart = page.getByRole("radio", { name: /^Smart/ });
  const relaxed = page.getByRole("radio", { name: /^Relaxed/ });
  await expect(smart).toBeChecked();
  await relaxed.click();
  await expect(relaxed).toBeChecked();
  await expect(smart).not.toBeChecked();
  await expect(page.getByText("Saved. Approval mode is now Relaxed.").first()).toBeVisible();
  const set = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/settings/mode");
  expect(set?.body).toEqual({ mode: "relaxed" });

  await page.reload();
  await reopenSignedIn(page);
  await openHousehold(page);
  await openScreen(page, "Approval mode");
  await expect(page.getByRole("radio", { name: /^Relaxed/ })).toBeChecked();
});

async function reopenSignedIn(page: Page) {
  await enableSemantics(page);
  await expect(chatInput(page)).toBeVisible();
}
