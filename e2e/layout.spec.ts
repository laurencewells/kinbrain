import { expect, test, type Page } from "@playwright/test";
import { clickBarrier, goTab, isTabSelected, openApp, resetMock, signIn, tabButton, type TabName } from "./helpers";

const TABS: TabName[] = ["Chat", "Calendar", "To-dos", "Brain"];

async function start(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await openApp(page);
  await signIn(page);
}

/** Bounding box of a field inside an editor, once its slide-in animation has settled. */
async function settledBox(page: Page, label: string) {
  const field = page.getByRole("textbox", { name: label });
  await expect(field).toBeVisible();
  let last = "";
  await expect
    .poll(async () => {
      const b = await field.boundingBox();
      const now = JSON.stringify(b);
      const settled = b !== null && now === last;
      last = now;
      return settled;
    }, { message: `${label} field position settles` })
    .toBe(true);
  return (await field.boundingBox())!;
}

async function openTodoEditor(page: Page) {
  await goTab(page, "To-dos");
  await page.getByRole("button", { name: "Add to-do" }).first().click();
  return settledBox(page, "What needs doing?");
}

async function openEventEditor(page: Page) {
  await goTab(page, "Calendar");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  return settledBox(page, "Title");
}

async function openRecordEditor(page: Page) {
  await goTab(page, "Brain");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  return settledBox(page, "Name");
}

test.beforeEach(async ({ request }) => {
  await resetMock(request, "member");
});

test("phone: bottom bar with four tabs, no rail, editor is a bottom sheet", async ({ page }) => {
  await start(page, 390, 844);
  await expect(page.getByRole("tab")).toHaveCount(4);
  for (const t of TABS) await expect(page.getByRole("tab", { name: t, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Tab \d+ of 4$/ })).toHaveCount(0);

  const box = await openTodoEditor(page);
  expect(box.y).toBeGreaterThan(844 / 3);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});

test("desktop: side rail with four labels and a capped content column", async ({ page }) => {
  await start(page, 1280, 840);
  await expect(page.getByRole("tab")).toHaveCount(0);
  for (const t of TABS) await expect(tabButton(page, t)).toBeVisible();
  await expect(page.getByRole("button", { name: /Tab \d+ of 4$/ })).toHaveCount(4);

  await goTab(page, "To-dos");
  const row = await page.getByRole("button", { name: /Book MOT for the Golf/ }).first().boundingBox();
  const rail = await tabButton(page, "Chat").boundingBox();
  expect(row!.width).toBeLessThanOrEqual(840);
  expect(row!.x).toBeGreaterThanOrEqual(rail!.x + rail!.width - 1);
});

for (const [name, open, label] of [
  ["to-do", openTodoEditor, "What needs doing?"],
  ["event", openEventEditor, "Title"],
  ["record", openRecordEditor, "Name"],
] as const) {
  test(`desktop: ${name} editor opens as a right panel and the barrier closes it`, async ({ page }) => {
    await start(page, 1280, 840);
    const box = await open(page);
    expect(box.x).toBeGreaterThanOrEqual(1280 - 420 - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    expect(box.width).toBeGreaterThan(420 - 100);
    expect(box.width).toBeLessThanOrEqual(420);

    await clickBarrier(page);
    await expect(page.getByRole("textbox", { name: label })).toHaveCount(0);
  });
}

test("middle width: rail shown, editors are bottom sheets", async ({ page }) => {
  await start(page, 800, 800);
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Tab \d+ of 4$/ })).toHaveCount(4);

  const box = await openTodoEditor(page);
  expect(box.y).toBeGreaterThan(800 / 3);
  // A bottom sheet spans the width, not a 420 px strip on the right.
  expect(box.x).toBeLessThan(800 - 420);
});

test("resizing desktop to phone swaps the rail for the bottom bar and keeps the tab", async ({ page }) => {
  await start(page, 1280, 840);
  await goTab(page, "Brain");
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.getByRole("button", { name: /Biscuit/ }).first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("tab")).toHaveCount(4);
  await expect(page.getByRole("button", { name: /Tab \d+ of 4$/ })).toHaveCount(0);
  await expect.poll(() => isTabSelected(tabButton(page, "Brain"))).toBe(true);
  await expect(page.getByRole("button", { name: /Biscuit/ }).first()).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 840 });
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect.poll(() => isTabSelected(tabButton(page, "Brain"))).toBe(true);
});
