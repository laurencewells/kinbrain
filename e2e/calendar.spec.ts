import { expect, test, type Page } from "@playwright/test";
import { calls, goTab, openApp, resetMock, signIn, typeInto } from "./helpers";

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await signIn(page);
  await goTab(page, "Calendar");
});

const addEvent = async (page: Page, title: string) => {
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await typeInto(page, "Title", title);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${title}`) })).toBeVisible();
};

const eventCalls = async (request: Parameters<typeof calls>[0], method: string) =>
  (await calls(request)).filter((c) => c.method === method && c.path.startsWith("/api/mobile/calendar/") && !c.path.endsWith("/feeds"));

test("shows the seeded event for today", async ({ page }) => {
  await expect(page.getByRole("button", { name: /^Ella's swimming 5:00 PM–6:00 PM/ })).toBeVisible();
});

test("creates an event with a chosen date and time", async ({ page, request }) => {
  // A day in this month that is not today, so the event only shows once that day is picked.
  const day = new Date().getDate() === 15 ? 16 : 15;

  await page.getByRole("button", { name: "Add", exact: true }).click();
  await typeInto(page, "Title", "Parents evening");
  await page.getByRole("button", { name: /^\w{3} \d+ \w{3} \d{4}$/ }).click();
  await page.getByRole("button", { name: new RegExp(`^${day}, `) }).click();
  await page.getByRole("button", { name: "OK" }).click();
  await page.getByRole("button", { name: "Starts 9:00 AM" }).click();
  await page.getByRole("button", { name: "Switch to text input mode" }).click();
  await typeInto(page, "Hour", "3");
  await typeInto(page, "Minute", "30");
  await page.getByRole("radio", { name: "PM" }).click();
  await page.getByRole("button", { name: "OK" }).click();
  await page.getByRole("button", { name: "Save" }).click();

  await page.getByRole("button", { name: new RegExp(`^\\w+ ${day} \\w+, `) }).click();
  await expect(page.getByRole("button", { name: /^Parents evening 3:30 PM–4:30 PM/ })).toBeVisible();

  const posts = (await calls(request)).filter((c) => c.method === "POST" && c.path === "/api/mobile/calendar");
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toMatchObject({ title: "Parents evening" });
  const start = new Date(posts[0]!.body.start_at);
  expect([start.getDate(), start.getHours(), start.getMinutes()]).toEqual([day, 15, 30]);
});

test("edits an event's title", async ({ page, request }) => {
  await addEvent(page, "Parents evening");
  await page.getByRole("button", { name: /^Parents evening/ }).click();
  await typeInto(page, "Title", "Parents evening (Year 4)");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByRole("button", { name: /^Parents evening \(Year 4\)/ })).toBeVisible();
  const patches = await eventCalls(request, "PATCH");
  expect(patches).toHaveLength(1);
  expect(patches[0]!.body).toMatchObject({ title: "Parents evening (Year 4)" });
});

test("choosing who it is for sends the attendee link", async ({ page, request }) => {
  await addEvent(page, "Parents evening");
  await page.getByRole("button", { name: /^Parents evening/ }).click();
  await page.getByRole("checkbox", { name: "Viv" }).click();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByRole("button", { name: /^Parents evening/ })).toBeVisible();
  const patches = await eventCalls(request, "PATCH");
  expect(patches).toHaveLength(1);
  expect(patches[0]!.body).toMatchObject({ attendees: ["person:viv"] });
});

test("setting a weekly repeat sends a recurrence rule", async ({ page, request }) => {
  await addEvent(page, "Parents evening");
  await page.getByRole("button", { name: /^Parents evening/ }).click();
  await page.getByRole("button", { name: /^Repeats/ }).click();
  await page.getByRole("menuitem", { name: /^Every week/ }).click();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByRole("button", { name: /^Parents evening/ })).toBeVisible();
  const patches = await eventCalls(request, "PATCH");
  expect(patches).toHaveLength(1);
  expect(patches[0]!.body.rrule).toMatch(/^FREQ=WEEKLY;BYDAY=(MO|TU|WE|TH|FR|SA|SU)$/);
});

test("deleting an event asks first, then removes it", async ({ page, request }) => {
  await addEvent(page, "Parents evening");
  await page.getByRole("button", { name: "Delete Parents evening" }).click();
  await expect(page.getByText('Delete "Parents evening"?')).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();

  await expect(page.getByRole("button", { name: /^Parents evening/ })).toHaveCount(0);
  expect(await eventCalls(request, "DELETE")).toHaveLength(1);
});
