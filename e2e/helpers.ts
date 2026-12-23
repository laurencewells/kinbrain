/**
 * Shared helpers for the web app Playwright suite. The app is Flutter (canvas),
 * so everything goes through Flutter's accessibility DOM, which openApp turns on.
 * Select by role, label or text only.
 */
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { DEFAULT_EMAIL, LOGIN_CODE, type SeedName } from "./mock/state";

export type Seed = SeedName;
export type TabName = "Chat" | "Calendar" | "To-dos" | "Brain";

/** One API request the mock received (`body` is parsed JSON, multipart fields, or null). */
export interface MockCall {
  method: string;
  path: string;
  body: any;
}

// ---- Mock control ----

/** Fresh household for `seed`; clears the call log and pending failures. */
export async function resetMock(request: APIRequestContext, seed: Seed = "member"): Promise<void> {
  const res = await request.post("/__test/reset", { data: { seed } });
  expect(res.ok(), `reset mock to ${seed}`).toBeTruthy();
}

/** Every /api request since the last reset, oldest first. */
export async function calls(request: APIRequestContext): Promise<MockCall[]> {
  const res = await request.get("/__test/calls");
  expect(res.ok(), "read mock call log").toBeTruthy();
  return (await res.json()) as MockCall[];
}

/**
 * The next request to `path` fails once with `status` and `{ error }`.
 * `path` is the full path without the query (`/api/mobile/me`) or the short
 * form (`me`, `/me`). `method` limits the failure to one HTTP method (default: any). Status 0 drops the connection (a network error).
 */
export async function failNext(
  request: APIRequestContext,
  path: string,
  status: number,
  error?: string,
  method?: string,
): Promise<void> {
  const res = await request.post("/__test/fail", { data: { path, status, error, method } });
  expect(res.ok(), `arm failure for ${path}`).toBeTruthy();
}

// ---- App ----

/**
 * Turns on Flutter's accessibility tree (it is off until the hidden
 * "Enable accessibility" placeholder is clicked). Call again after page.reload().
 */
export async function enableSemantics(page: Page): Promise<void> {
  const placeholder = page.locator("flt-semantics-placeholder");
  const nodes = page.locator("flt-semantics");
  await expect
    .poll(
      async () => {
        if ((await nodes.count()) > 0) return true;
        if ((await placeholder.count()) > 0) {
          // The placeholder sits off-screen, so a real click can't reach it.
          await placeholder.dispatchEvent("click").catch(() => undefined);
        }
        return (await nodes.count()) > 0;
      },
      { message: "Flutter semantics did not turn on", timeout: 30_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
}

/** Loads the web app and turns on its accessibility tree. */
export async function openApp(page: Page): Promise<void> {
  await page.goto("/app/");
  await enableSemantics(page);
}

/**
 * Types into the text field labelled `label` (its label, hint or other
 * accessible name; a string matches as a substring). Clicking the field makes
 * Flutter focus its real <input>/<textarea>; the text goes into that element
 * and replaces what was there.
 */
export async function typeInto(page: Page, label: string | RegExp, text: string): Promise<void> {
  const field = page.getByRole("textbox", { name: label });
  await field.click();
  const editing = page.locator("input:focus, textarea:focus");
  await expect(editing, `focus the "${label}" field`).toHaveCount(1);
  await editing.fill(text);
  await expect(editing).toHaveValue(text);
}

/** The Chat screen's message box: present once the signed-in shell is up. */
export function chatInput(page: Page): Locator {
  return page.getByRole("textbox", { name: "Message Kinbrain" });
}

/** Signs in with the emailed-code flow (the mock accepts 123456) and waits for Chat. */
export async function signIn(page: Page, email: string = DEFAULT_EMAIL): Promise<void> {
  await typeInto(page, "Email address", email);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await typeInto(page, "6-digit code", LOGIN_CODE);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(chatInput(page)).toBeVisible();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The entry for a main tab: a `tab` in the phone's bottom bar, or a button
 * named "<Name> Tab n of 4" in the wide layout's side rail.
 */
export function tabButton(page: Page, name: TabName): Locator {
  return page
    .getByRole("tab", { name, exact: true })
    .or(page.getByRole("button", { name: new RegExp(`^${escapeRegExp(name)}\\s+Tab \\d+ of \\d+$`) }));
}

/** Whether a tab entry is the current one (bottom bar: aria-selected; rail: aria-current). */
export async function isTabSelected(tab: Locator): Promise<boolean> {
  const [selected, current] = await Promise.all([
    tab.getAttribute("aria-selected"),
    tab.getAttribute("aria-current"),
  ]);
  return selected === "true" || current === "true";
}

/** Switches to a main tab and waits until it is the selected one. */
export async function goTab(page: Page, name: TabName): Promise<void> {
  const tab = tabButton(page, name);
  await tab.click();
  await expect.poll(() => isTabSelected(tab), { message: `${name} tab selected` }).toBe(true);
}

/** Opens Household & Account, then the admin-only Household screen. */
export async function openHousehold(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Household & Account" }).click();
  await page.getByRole("button", { name: /^Household\b.*People, invites and settings/ }).click();
  await expect(page.getByRole("button", { name: /^People\b.*Members, invites and web sign-ins/ })).toBeVisible();
}

/**
 * Clicks the dimmed barrier beside a desktop editor panel. The panel is at most
 * 420 px wide and docked right, so (300, 420) is on the barrier at widths of
 * 800 px and up.
 */
export async function clickBarrier(page: Page): Promise<void> {
  await page.mouse.click(300, 420);
}
