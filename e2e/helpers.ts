import { expect, type Page } from "@playwright/test";

/**
 * Helpers shared by the two gate specs. See e2e/README.md — in particular
 * for why signing in types a fixed six-digit code.
 */

const EMAIL_FIELD = /email/i;
/**
 * The input itself, not a label match. `/password/i` also matched Clerk's
 * "Show password" toggle button, so the fill died on a strict-mode violation.
 * The email step above is left as a label match because it resolves to one
 * element — Clerk renders no second control beside it.
 */
const PASSWORD_FIELD = "input#password-field";
/**
 * Exact, because Clerk's sign-in also renders "Continue with Google" when the
 * instance has a social connection enabled — a development instance does by
 * default. `/continue/i` matched both and every sign-in died on a strict-mode
 * violation.
 */
const CONTINUE = "Continue";
/**
 * Clerk's new-device step. Every Playwright run gets a fresh browser profile,
 * so every run is a new device and this is asked for every time.
 */
const VERIFICATION_PROMPT = "Enter verification code";
/**
 * Clerk's fixed test code. Both accounts are `+clerk_test` addresses on a
 * development instance, where Clerk sends no mail at all and accepts exactly
 * this code — its documented path for automated sign-in, not a setting that
 * weakens the instance. It does nothing on a production instance.
 */
const TEST_CODE = "424242";
/**
 * Long enough for Clerk to decide, short enough that a sign-in which is
 * genuinely broken reports it. Without a bound, a step that never appears
 * hangs until the fifteen-minute test timeout and the failure says only that
 * the test ran out of time.
 */
const CLERK_STEP_MS = 20_000;
/**
 * Vercel's protection-bypass query parameters, which also work as headers.
 *
 * The header form is not used. `extraHTTPHeaders` would put the secret on
 * every request the context makes, Clerk's hosted form included, and that
 * secret belongs to Alex's Vercel project and to nobody else. One navigation
 * with it in the query string sets a `_vercel_jwt` cookie scoped to the
 * deployment, and everything after that is carried by the cookie — including
 * `context.request`, which shares the jar.
 *
 * The secret does land in the Playwright trace for that one request. Traces
 * are gitignored; so is the `.env.local` the secret comes from.
 */
const BYPASS_PARAMS =
  "x-vercel-set-bypass-cookie=true&x-vercel-protection-bypass";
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
 * Resolves true once Clerk has actually sent a code, false if it never does.
 *
 * It has to be armed before the click that causes the request, which is why
 * this is a free function and not something `passDeviceCheck` can do for
 * itself. Rejection is folded into `false` here so that the unawaited promise
 * cannot become an unhandled rejection while the form is still being filled.
 *
 * The URL is matched on "prepare" rather than on one endpoint, because which
 * one Clerk calls depends on whether it treats the code as a first factor, a
 * second factor or a device check.
 */
function watchForCodeToBeSent(page: Page): Promise<boolean> {
  return page
    .waitForResponse(
      (response) =>
        response.url().includes("prepare") &&
        response.request().method() === "POST" &&
        response.ok(),
      { timeout: CLERK_STEP_MS }
    )
    .then(
      () => true,
      () => false
    );
}

/**
 * Clears Clerk's "You're signing in from a new device" step when it appears.
 *
 * The six boxes render before Clerk has finished sending the code, and typing
 * into them early is refused with "You need to send a verification code before
 * attempting to verify" — which looks exactly like a wrong code. So this waits
 * for the send to come back before typing. Clerk's own field then submits
 * itself once the sixth digit lands; there is no button to press.
 *
 * The step is skipped when Clerk already trusts the device, which is why a
 * missing box returns quietly rather than failing — what proves the sign-in
 * landed is the `waitForURL` that follows it.
 */
async function passDeviceCheck(
  page: Page,
  sent: Promise<boolean>
): Promise<void> {
  const code = page.getByRole("textbox", { name: VERIFICATION_PROMPT });
  const asked = await code
    .waitFor({ state: "visible", timeout: CLERK_STEP_MS })
    .then(
      () => true,
      () => false
    );

  if (!asked) {
    return;
  }

  if (!(await sent)) {
    throw new Error(
      "Clerk asked for a verification code but never sent one. Check that the account is a `+clerk_test` address on a development instance."
    );
  }

  await code.pressSequentially(TEST_CODE);
}

/**
 * Clears Vercel Authentication, when the run is pointed at a protected
 * deployment and a bypass secret is available.
 *
 * The `gatchapom` project is protected on every URL it has, so without this an
 * unauthenticated browser is answered by vercel.com/sso-api and never reaches
 * Clerk — the sign-in fails on a missing email field, which says nothing about
 * why. Unset secret means a local run, where there is nothing to clear.
 */
async function passDeploymentProtection(page: Page): Promise<void> {
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

  if (!secret) {
    return;
  }

  await page.goto(`/?${BYPASS_PARAMS}=${encodeURIComponent(secret)}`);
}

/**
 * Signs in through Clerk's own hosted form.
 *
 * Clerk's bot protection can refuse an automated sign-in unless the run is
 * carrying a testing token. It has not refused this instance, so `@clerk/testing`
 * stays uninstalled; if it ever does, the fix is `clerkSetup()` in a global
 * setup plus `setupClerkTestingToken({ page })` before each `goto`.
 */
export async function signIn(page: Page, account: Account): Promise<void> {
  await passDeploymentProtection(page);

  await page.goto("/sign-in");

  await page.getByLabel(EMAIL_FIELD).fill(account.email);
  await page.getByRole("button", { exact: true, name: CONTINUE }).click();

  await page.locator(PASSWORD_FIELD).fill(account.password);

  const sent = watchForCodeToBeSent(page);

  await page.getByRole("button", { exact: true, name: CONTINUE }).click();

  await passDeviceCheck(page, sent);

  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), {
    timeout: CLERK_STEP_MS,
  });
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
