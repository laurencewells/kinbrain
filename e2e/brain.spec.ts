import { expect, test, type Page } from "@playwright/test";
import { calls, goTab, openApp, resetMock, signIn, typeInto } from "./helpers";

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "member");
  await openApp(page);
  await signIn(page);
  await goTab(page, "Brain");
  // Wide screens open on the graph; these tests read the list.
  await page.getByRole("button", { name: "List", exact: true }).click();
});

const record = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(label) }).first();

test("lists the household's records", async ({ page }) => {
  await expect(record(page, "Biscuit")).toBeVisible();
  await expect(record(page, "Sam")).toBeVisible();
});

test("editing a record's name patches the node", async ({ page, request }) => {
  await record(page, "Biscuit").click();
  await typeInto(page, "Name", "Biscuit the dog");
  await page.getByRole("button", { name: "Save" }).click();

  await expect(record(page, "Biscuit the dog")).toBeVisible();
  const patches = (await calls(request)).filter((c) => c.method === "PATCH");
  expect(patches).toHaveLength(1);
  expect(patches[0]!.path).toBe("/api/mobile/node/pet%3Abiscuit");
  expect(patches[0]!.body).toMatchObject({ label: "Biscuit the dog" });
});

test("adding a record posts a new node", async ({ page, request }) => {
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await typeInto(page, "Name", "Pippa");
  await page.getByRole("button", { name: "Add", exact: true }).last().click();

  await expect(record(page, "Pippa")).toBeVisible();
  const posts = (await calls(request)).filter((c) => c.method === "POST" && c.path === "/api/mobile/node");
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toMatchObject({ label: "Pippa", type: "Person" });
});

test("deleting a record asks first, then forgets it", async ({ page, request }) => {
  await record(page, "Biscuit").click();
  await page.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(page.getByText("Forget Biscuit?")).toBeVisible();
  await page.getByRole("button", { name: "Forget", exact: true }).click();

  await expect(record(page, "Biscuit")).toHaveCount(0);
  const log = await calls(request);
  expect(log).toContainEqual(expect.objectContaining({ method: "DELETE", path: "/api/mobile/node/pet%3Abiscuit" }));
});

test("a record lists what it is connected to, and the graph view shows the links", async ({ page }) => {
  await record(page, "VW Golf").click();
  await expect(page.getByText("Connected to")).toBeVisible();
  await expect(page.getByText("owned by")).toBeVisible();
  await expect(page.getByText("covered by")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).first().click();

  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await expect(page.getByText(/Graph of \d+ records and 7 links/)).toBeVisible();
});

test("rows say what a record is, not its id", async ({ page }) => {
  await expect(page.getByText("vehicle:golf")).toHaveCount(0);
  await expect(page.getByText(/MOT due next week|Registration AB19 XYZ/)).toBeVisible();
});
