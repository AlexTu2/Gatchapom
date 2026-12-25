import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright, for the two gates that need a real browser.
 *
 * NOTHING HERE HAS EVER BEEN RUN. See e2e/README.md: both specs need two Clerk
 * accounts and a deployed URL, and neither exists yet. They are written now so
 * that the gates are a thing somebody can execute rather than a thing somebody
 * has to design first, and they are labelled unrun so nobody mistakes them for
 * evidence.
 *
 * There is no `webServer` on purpose. The Phase 3 gate says "on the beta URL",
 * and a locally started server with a local database would not be testing the
 * thing the gate is about.
 */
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
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
