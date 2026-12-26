import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright, for the two gates that need a real browser.
 *
 * There is no `webServer` on purpose. The Phase 3 gate says "on the beta URL",
 * so the URL comes from E2E_BASE_URL and the server is somebody else's problem.
 * See e2e/README.md for the accounts these need.
 */

/**
 * The six E2E_* variables live in a gitignored `.env.local` at the repo root.
 *
 * Bun loads that file for its own runtime, but `playwright test` runs the
 * config and the workers under Node, which does not — so `bun run test:e2e`
 * reached the specs with every variable unset and `required()` threw on the
 * first one. Reading it here is explicit, works under `npx playwright test`
 * too, and needs no dependency. A variable already in the environment wins, so
 * CI can pass them in without a file.
 */
const ENV_LINE = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/;
const WRAPPING_QUOTES = /^"(.*)"$/;

function loadRootEnv(): void {
  let text: string;

  try {
    text = readFileSync(join(import.meta.dirname, ".env.local"), "utf8");
  } catch {
    // No file is fine: CI passes these as real environment variables, and a
    // missing one is reported by `required()` with a sentence about why.
    return;
  }

  for (const line of text.split("\n")) {
    const match = ENV_LINE.exec(line);

    if (!match) {
      continue;
    }

    const [, key, raw] = match;

    if (process.env[key] === undefined) {
      process.env[key] = raw.trim().replace(WRAPPING_QUOTES, "$1");
    }
  }
}

loadRootEnv();

export default defineConfig({
  testDir: "./e2e",

  // Each spec waits out a real ten-minute focus session, because the server
  // stamps the clock and refuses an early finish. The whole point of v2 is
  // that there is no switch to make this faster.
  timeout: 15 * 60 * 1000,
  expect: { timeout: 15 * 1000 },

  // Gate 4 drives two browsers against one room; running specs in parallel on
  // the same two accounts would have them trip over each other.
  workers: 1,
  fullyParallel: false,

  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],

  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",

    // A click or a fill has no timeout of its own by default, so a control
    // that never appears hangs until the fifteen minutes above are gone and
    // the report says only "test timeout". Thirty seconds is far more than any
    // of these pages need, and a failure now names the locator that waited.
    // The one genuinely long wait — ten minutes for the focus session — is an
    // `expect` with its own timeout and is unaffected.
    actionTimeout: 30 * 1000,
    navigationTimeout: 30 * 1000,
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
