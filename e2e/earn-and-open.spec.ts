import { expect, test } from "@playwright/test";
import { admin, balanceOnStore, finishSession, signIn } from "./helpers";

/**
 * PHASE 3 GATE — "A Playwright 'earn, then open a pack' test passes on the
 * beta URL."
 *
 * Passing as of 2026-12-25, against a production build on localhost talking
 * to the Neon database. See e2e/README.md for what it needs.
 *
 * The seeded starter pack costs 40 coins and ten minutes of focus earns 4, so
 * earning a starter pack honestly takes a hundred minutes. Rather than fake
 * the earning — which is the exact thing v1 got wrong — this creates a
 * four-coin pack through the admin route first, so one real ten-minute session
 * pays for exactly one pack. Everything after that is the gate's sequence with
 * nothing simulated: the server starts the clock, the server pays, the server
 * draws.
 */

// Every name carries this, because each run leaves its rows behind and a
// locator that matches last run's pack as well as this one is a flake.
const RUN_ID = Date.now().toString(36);
const PACK_CODE = `e2e_${RUN_ID}`;
const PACK_NAME = `E2E pack ${RUN_ID}`;
const STICKER_CODE = `e2e_${RUN_ID}_card`;
const STICKER_NAME = `E2E card ${RUN_ID}`;

// "Open 1 — 4" and "Open 10 — 40" both start "Open 1", so the dash is part of
// the anchor or Playwright's strict mode rejects the click.
const OPEN_ONE = /^Open 1 —/;
const SPENT_LINE = /Spent 4, balance now/;

/** Ten minutes pays 4, and every fourth completion adds 50 on top. */
const TEN_MINUTES = 4;
const BONUS = 50;

test("earn in a focus session, then open a pack with it", async ({ page }) => {
  await signIn(page, admin());

  // A pack priced at exactly one ten-minute session.
  await page.goto("/admin/catalogue");
  // There is no heading on this page — the Header component renders a
  // breadcrumb — so the form itself is what proves we are not on a 404.
  await expect(page.getByText("New pack")).toBeVisible();

  await page.getByLabel("Code").first().fill(PACK_CODE);
  await page.getByLabel("Name").first().fill(PACK_NAME);
  await page.getByLabel("Price").fill(String(TEN_MINUTES));
  await page.getByLabel("Cards").fill("1");
  await page.getByRole("button", { name: "Create pack" }).click();

  const packRow = page.locator("li", { hasText: PACK_CODE });
  await expect(packRow).toBeVisible();

  // A pack with no stickers in it cannot be opened — the server refuses with
  // PACK_EMPTY rather than drawing nothing — so it needs one card.
  await page
    .getByLabel("Pack")
    .selectOption({ label: `${PACK_NAME} (${PACK_CODE})` });
  await page.getByLabel("Code").last().fill(STICKER_CODE);
  await page.getByLabel("Name").last().fill(STICKER_NAME);
  await page.getByLabel("Weight").fill("1");
  await page.getByLabel("Image key").fill(`stickers/${STICKER_CODE}.svg`);
  await page.getByRole("button", { name: "Create sticker" }).click();
  await expect(packRow).toContainText("1 sticker");

  const before = await balanceOnStore(page);

  // Ten minutes, actually waited out.
  await finishSession(page, 10);

  // The bonus lands on every fourth completion and this account's count
  // carries across runs, so either amount is correct — what must not happen is
  // some third number.
  const earned = await balanceOnStore(page);
  expect([before + TEN_MINUTES, before + TEN_MINUTES + BONUS]).toContain(
    earned
  );

  // Open it. The card that comes back was drawn on the server with
  // crypto.randomInt; the browser is told what it got.
  const packCard = page
    .locator("div")
    .filter({ hasText: PACK_NAME })
    .filter({ has: page.getByRole("button", { name: OPEN_ONE }) })
    .last();

  await packCard.getByRole("button", { name: OPEN_ONE }).click();

  await expect(packCard.getByText(SPENT_LINE)).toBeVisible();
  await expect(packCard.getByText(`${STICKER_NAME} · common`)).toBeVisible();

  // And the collection has it.
  await page.goto("/collection");
  await expect(page.getByText(STICKER_NAME)).toBeVisible();

  expect(await balanceOnStore(page)).toBe(earned - TEN_MINUTES);
});
