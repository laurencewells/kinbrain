import { expect, test, type Page } from "@playwright/test";
import { calls, openApp, openHousehold, resetMock, signIn, typeInto } from "./helpers";

// Cards merge their texts into one group, so "ready" is matched against group names.
async function openTile(page: Page, title: string, ready: RegExp) {
  await page.getByRole("button", { name: new RegExp(`^${title}\\b`) }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByRole("group", { name: ready })).toBeVisible();
}

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, "admin");
  await openApp(page);
  await signIn(page);
  await openHousehold(page);
});

test("minting an MCP token shows it once, then only its prefix; Revoke deletes it", async ({ page, request }) => {
  await openTile(page, "Connect other apps", /^Claude Desktop\s+fmcp_9f3a… • can view/);

  await page.getByRole("button", { name: "New token" }).click();
  await typeInto(page, "Label", "Laptop");
  const form = page.getByRole("alertdialog");
  await form.getByRole("button", { name: /Access/ }).click();
  await page.getByRole("menuitem", { name: "Can view and edit" }).click();
  await form.getByRole("button", { name: "Create" }).click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("You won't see this again.")).toBeVisible();
  await expect(dialog.getByText(/^fmcp_e2e\d+_x{8}secretpart\d+$/)).toBeVisible();
  const mint = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/mcp/tokens");
  expect(mint?.body).toEqual({ label: "Laptop", scope: "read-write" });

  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByText(/secretpart/)).toHaveCount(0);
  await expect(page.getByLabel(/secretpart/)).toHaveCount(0);
  await expect(page.getByRole("group", { name: /secretpart/ })).toHaveCount(0);
  const row = page.getByRole("group", { name: /^Laptop\s+fmcp_e2e\d+_… • can view and edit/ });
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: "Revoke" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByText("Revoke Laptop?")).toBeVisible();
  await confirm.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(page.getByRole("group", { name: /^Laptop/ })).toHaveCount(0);
  const del = (await calls(request)).find((c) => c.method === "DELETE");
  expect(del?.path).toBe("/api/mobile/mcp/tokens");
  expect(del?.body).toMatchObject({ tokenHash: expect.stringMatching(/^hash_e2e_/) });
});

test("revoking the seeded MCP token: Keep does nothing, Revoke sends its tokenHash", async ({ page, request }) => {
  await openTile(page, "Connect other apps", /^Claude Desktop/);
  const row = page.getByRole("group", { name: /^Claude Desktop/ });
  await row.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect((await calls(request)).filter((c) => c.method === "DELETE")).toHaveLength(0);

  await row.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(page.getByRole("group", { name: /^Claude Desktop/ })).toHaveCount(0);
  const del = (await calls(request)).find((c) => c.method === "DELETE");
  expect(del?.body).toEqual({ tokenHash: "hash_claude_desktop" });
});

test("AI key shows only the hint; saving sends the key once and clears the field", async ({ page, request }) => {
  await openTile(page, "AI key", /^Using your own key\s+Key …a1b2 • anthropic/);

  await typeInto(page, "API key", "sk-ant-supersecret-9876");
  await page.getByRole("button", { name: "Save key" }).click();
  await expect(page.getByText("Key saved.").first()).toBeVisible();

  const save = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/ai-config");
  expect(save?.body).toMatchObject({ provider: "anthropic", apiKey: "sk-ant-supersecret-9876" });
  await expect(page.getByRole("group", { name: /Key …9876 • anthropic/ })).toBeVisible();
  await expect(page.getByText(/supersecret/)).toHaveCount(0);
  await expect(page.getByLabel(/supersecret/)).toHaveCount(0);
  await expect(page.getByRole("group", { name: /supersecret/ })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "API key" })).toHaveValue("");
});

test("Base URL appears only for openai, openrouter and ollama", async ({ page }) => {
  await openTile(page, "AI key", /^Using your own key/);
  await expect(page.getByRole("textbox", { name: "Base URL" })).toHaveCount(0);

  for (const provider of ["openai", "openrouter", "ollama"]) {
    await page.getByRole("button", { name: /Provider/ }).click();
    await page.getByRole("menuitem", { name: provider }).click();
    await expect(page.getByRole("textbox", { name: "Base URL" })).toBeVisible();
  }
  await page.getByRole("button", { name: /Provider/ }).click();
  await page.getByRole("menuitem", { name: "google" }).click();
  await expect(page.getByRole("textbox", { name: "Base URL" })).toHaveCount(0);
});

test("a custom OpenAI endpoint saves an extra header; reload shows its name, never its value", async ({ page, request }) => {
  await openTile(page, "AI key", /^Using your own key/);
  await page.getByRole("button", { name: /Provider/ }).click();
  await page.getByRole("menuitem", { name: "openai" }).click();
  await expect(page.getByRole("textbox", { name: "Header name" })).toHaveCount(0);
  // Typing refreshes Flutter's stale semantics rects after the Base URL field appears.
  await typeInto(page, "API key", "dapi-secret-1824");
  await typeInto(page, "Base URL", "https://dbc.example.com/ai-gateway/mlflow/v1");
  await typeInto(page, "Header name", "X-Databricks-Org-Id");
  await typeInto(page, "Value", "1234");
  await page.getByRole("button", { name: "Add header" }).click();
  await expect(page.getByText("Saving replaces all extra headers — re-add any you still need.")).toBeVisible();
  await page.getByRole("button", { name: "Save key" }).click();
  await expect(page.getByText("Key saved.").first()).toBeVisible();

  const save = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/ai-config");
  expect(save?.body).toMatchObject({
    provider: "openai",
    baseUrl: "https://dbc.example.com/ai-gateway/mlflow/v1",
    headers: { "X-Databricks-Org-Id": "1234" },
  });

  await openApp(page); // a fresh load: the session is kept
  await openHousehold(page);
  await openTile(page, "AI key", /^Using your own key\s+Key …1824 • openai/);
  await expect(page.getByText("X-Databricks-Org-Id")).toBeVisible();
  await expect(page.getByText(/1234/)).toHaveCount(0);
  await expect(page.getByLabel(/1234/)).toHaveCount(0);
  await expect(page.getByRole("group", { name: /1234/ })).toHaveCount(0);
});

test("removing the AI key asks first and the form shows the server's default provider", async ({ page, request }) => {
  await openTile(page, "AI key", /^Using your own key/);
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Keep" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect((await calls(request)).filter((c) => c.method === "DELETE")).toHaveLength(0);
  await expect(page.getByRole("group", { name: /^Using your own key/ })).toBeVisible();

  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("Using the default key")).toBeVisible();
  expect((await calls(request)).filter((c) => c.method === "DELETE" && c.path === "/api/mobile/ai-config")).toHaveLength(1);

  // The form was re-seeded from the server (google / gemini), not left on anthropic.
  await expect(page.getByRole("button", { name: /Provider/ })).toContainText("google");
  const model = page.getByRole("textbox", { name: /Model/ });
  await model.click();
  await expect(model).toHaveValue("gemini-2.5-flash");
});

test("Email shows the inbox address and manages allowed senders", async ({ page, request }) => {
  await openTile(page, "Email", /^tessa@example\.com/);
  await expect(page.getByLabel("hartley@in.example.com")).toBeVisible();

  await typeInto(page, /Allow a sender/, "@school.example");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const row = page.getByRole("group", { name: /^@school\.org\.uk/ });
  await expect(row).toBeVisible();
  const add = (await calls(request)).find((c) => c.method === "POST" && c.path === "/api/mobile/email/allowlist");
  expect(add?.body).toMatchObject({ pattern: "@school.example" });

  await row.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("group", { name: /^@school\.org\.uk/ })).toHaveCount(0);
  const del = (await calls(request)).find((c) => c.method === "DELETE");
  expect(del?.path).toBe("/api/mobile/email/allowlist/%40school.example");
});
