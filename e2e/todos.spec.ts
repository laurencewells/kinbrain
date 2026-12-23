import { expect, test } from "@playwright/test";
import { calls, goTab, openApp, resetMock, signIn, typeInto } from "./helpers";

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await signIn(page);
  await goTab(page, "To-dos");
});

const row = (page: import("@playwright/test").Page, title: string) =>
  page.getByRole("button", { name: new RegExp(title) }).first();

test("lists the open to-dos", async ({ page }) => {
  await expect(row(page, "Book MOT for the Golf")).toBeVisible();
  await expect(row(page, "Renew passports")).toHaveCount(0);
});

test("creates a to-do", async ({ page, request }) => {
  await page.getByRole("button", { name: "Add to-do" }).first().click();
  await typeInto(page, "What needs doing?", "Pick up the dry cleaning");
  await page.getByRole("button", { name: "Add to-do" }).last().click();

  await expect(row(page, "Pick up the dry cleaning")).toBeVisible();
  const posts = (await calls(request)).filter((c) => c.method === "POST" && c.path === "/api/mobile/todos");
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toMatchObject({ title: "Pick up the dry cleaning" });
});

test("completing a to-do ticks it at once, offers Undo, then moves it out of the open list", async ({ page, request }) => {
  await page.getByRole("checkbox", { name: "Complete Return library books" }).click();

  await expect(page.getByText("Done: Return library books")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(row(page, "Return library books")).toHaveCount(0);
  const log = await calls(request);
  expect(log).toContainEqual(expect.objectContaining({ method: "POST", path: "/api/mobile/todos/todo%3A2/complete" }));
  await page.getByRole("checkbox", { name: "Completed" }).click();
  await expect(row(page, "Return library books")).toBeVisible();
});

test("editing the due date patches the to-do", async ({ page, request }) => {
  await row(page, "Return library books").click();
  await page.getByRole("button", { name: /^Due / }).click();
  await page.getByRole("button", { name: /^20, / }).click();
  await page.getByRole("button", { name: "OK" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(async () => (await calls(request)).filter((c) => c.method === "PATCH").length).toBe(1);
  const patch = (await calls(request)).find((c) => c.method === "PATCH")!;
  expect(patch.path).toBe("/api/mobile/todos/todo%3A2");
  expect(patch.body.due_date).toMatch(/-20$/);
});

test("deleting a to-do removes it", async ({ page, request }) => {
  await row(page, "Return library books").click();
  await page.getByRole("button", { name: "Delete to-do" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();

  await expect(row(page, "Return library books")).toHaveCount(0);
  const log = await calls(request);
  expect(log).toContainEqual(expect.objectContaining({ method: "DELETE", path: "/api/mobile/todos/todo%3A2" }));
});

test("undo after completing reopens the to-do", async ({ page, request }) => {
  await page.getByRole("checkbox", { name: "Complete Return library books" }).click();
  await page.getByRole("button", { name: "Undo" }).click();

  await expect(row(page, "Return library books")).toBeVisible();
  await expect
    .poll(async () => (await calls(request)).some((c) => c.method === "POST" && c.path === "/api/mobile/todos/todo%3A2/reopen"))
    .toBe(true);
});

test("Mark done in the editor completes the to-do", async ({ page, request }) => {
  await row(page, "Return library books").click();
  await page.getByRole("button", { name: "Mark done" }).click();

  await expect(row(page, "Return library books")).toHaveCount(0);
  const log = await calls(request);
  expect(log).toContainEqual(expect.objectContaining({ method: "POST", path: "/api/mobile/todos/todo%3A2/complete" }));
});

test("a shared to-do can be reassigned to a member", async ({ page, request }) => {
  await row(page, "Return library books").click();
  await page.getByRole("checkbox", { name: "Viv" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(async () => (await calls(request)).filter((c) => c.method === "PATCH").length).toBe(1);
  const patch = (await calls(request)).find((c) => c.method === "PATCH")!;
  expect(patch.body.assignee_person_id).toBe("person:viv");
  await expect(row(page, "Return library books.*Viv")).toBeVisible();
});

test("the editor only offers members with an account, not every person", async ({ page }) => {
  await row(page, "Return library books").click();
  await expect(page.getByRole("checkbox", { name: "Whole household" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Viv" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Grandma Jean/ })).toHaveCount(0);
});
