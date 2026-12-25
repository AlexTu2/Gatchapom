import { expect, type Page } from "@playwright/test";

/**
 * Helpers shared by the two gate specs. Unrun — see e2e/README.md.
 */

const EMAIL_FIELD = /email/i;
const PASSWORD_FIELD = /password/i;
const CONTINUE = /continue/i;
const BALANCE_LABEL = /^Balance$/;
const COLLECT = /^Collect$/;
const SKIP_THE_BREAK = /^Skip the break$/;

export interface Account {
  readonly email: string;
  readonly password: string;
}

function required(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(
      `${name} is not set. These specs need two real Clerk accounts and a deployed URL; see e2e/README.md.`
    );
  }

  return value;
}

/** The admin account. Gate 3 needs one to create a cheap pack. */
export function admin(): Account {
  return {
    email: required("E2E_ADMIN_EMAIL"),
    password: required("E2E_ADMIN_PASSWORD"),
  };
}

/** A plain member. Gate 4 needs a second person in the room. */
export function member(): Account {
  return {
    email: required("E2E_MEMBER_EMAIL"),
    password: required("E2E_MEMBER_PASSWORD"),
  };
}

/**
 * Signs in through Clerk's own hosted form.
 *
 * Clerk's bot protection will refuse an automated sign-in unless the run is
 * carrying a testing token. When these specs are first run, expect this to be
 * the first thing that fails, and the fix is `@clerk/testing`:
 * `clerkSetup()` in a global setup plus `setupClerkTestingToken({ page })`
 * before each `goto`. That package is not installed, so this helper does the
 * plain thing and the README says why.
 */
export async function signIn(page: Page, account: Account): Promise<void> {
  await page.goto("/sign-in");

  await page.getByLabel(EMAIL_FIELD).fill(account.email);
  await page.getByRole("button", { name: CONTINUE }).click();

  await page.getByLabel(PASSWORD_FIELD).fill(account.password);
  await page.getByRole("button", { name: CONTINUE }).click();

  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
}

/** The balance as the store page shows it. */
export async function balanceOnStore(page: Page): Promise<number> {
  await page.goto("/store");
  const shown = await page
    .locator("p", { hasText: BALANCE_LABEL })
    .locator("xpath=following-sibling::p[1]")
    .innerText();

  return Number.parseInt(shown.trim(), 10);
}

/**
 * Runs one focus session of the given length, start to collected.
 *
 * It really does wait. `completeSession` compares against the timestamp the
 * database wrote at start and allows five seconds of skew, so there is no
 * shortcut from here — which is the behaviour under test.
 *
 * It returns only once the break view has appeared. Clicking Collect starts
 * the server action; navigating away before it settles would race the write
 * that the next assertion is about to read.
 */
export async function finishSession(
  page: Page,
  minutes: number
): Promise<void> {
  await page.goto("/focus");
  await page.getByRole("button", { name: `${minutes} minutes` }).click();

  const collect = page.getByRole("button", { name: COLLECT });
  await expect(collect).toBeEnabled({ timeout: (minutes + 1) * 60 * 1000 });
  await collect.click();

  // `beginBreak` runs on success and only on success, so this is the signal
  // that the completion landed.
  await expect(
    page.getByRole("button", { name: SKIP_THE_BREAK })
  ).toBeVisible();
}
