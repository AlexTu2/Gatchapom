import { expect, test } from "@playwright/test";
import { admin, balanceOnStore, finishSession, signIn } from "./helpers";

/**
 * PHASE 3 GATE — "A Playwright 'earn, then open a pack' test passes on the
 * beta URL."
 *
 * UNRUN. No Clerk accounts and no deployment exist yet. See e2e/README.md.
 *
 * The seeded starter pack costs 40 coins and ten minutes of focus earns 4, so
 * earning a starter pack honestly takes a hundred minutes. Rather than fake
 * the earning — which is the exact thing v1 got wrong — this creates a
 * four-coin pack through the admin route first, so one real ten-minute session
 * pays for exactly one pack. Everything after that is the gate's sequence with
 * nothing simulated: the server starts the clock, the server pays, the server
 * draws.
 */

const CATALOGUE_HEADING = /catalogue/i;
const OPEN_ONE = /^Open 1/;
const SPENT_LINE = /Spent 4, balance now/;
const DRAWN_CARD = /Test card · common/;

const RUN_ID = Date.now().toString(36);
const PACK_CODE = `e2e_${RUN_ID}`;
const STICKER_CODE = `e2e_${RUN_ID}_card`;

test("earn in a focus session, then open a pack with it", async ({ page }) => {
  await signIn(page, admin());

  // A pack priced at exactly one ten-minute session.
  await page.goto("/admin/catalogue");
  await expect(
    page.getByRole("heading", { name: CATALOGUE_HEADING })
  ).toBeVisible();

  await page.getByLabel("Code").first().fill(PACK_CODE);
  await page.getByLabel("Name").first().fill(`E2E ${RUN_ID}`);
  await page.getByLabel("Price").fill("4");
  await page.getByLabel("Cards").fill("1");
  await page.getByRole("button", { name: "Create pack" }).click();
  await expect(page.getByText(PACK_CODE)).toBeVisible();

  // A pack with no stickers in it cannot be opened — the server refuses with
  // PACK_EMPTY rather than drawing nothing — so it needs one card.
  await page
    .getByLabel("Pack")
    .selectOption({ label: `E2E ${RUN_ID} (${PACK_CODE})` });
  await page.getByLabel("Code").last().fill(STICKER_CODE);
  await page.getByLabel("Name").last().fill("Test card");
  await page.getByLabel("Weight").fill("1");
  await page.getByLabel("Image key").fill(`stickers/${STICKER_CODE}.svg`);
  await page.getByRole("button", { name: "Create sticker" }).click();
  await expect(page.getByText("1 sticker")).toBeVisible();

  const before = await balanceOnStore(page);

  // Ten minutes, actually waited out.
  await finishSession(page, 10);

  const earned = await balanceOnStore(page);
  expect(earned).toBe(before + 4);

  // Open it. The card that comes back was drawn on the server with
  // crypto.randomInt; the browser is told what it got.
  const pack = page
    .locator("div", { hasText: `E2E ${RUN_ID}` })
    .filter({ has: page.getByRole("button", { name: OPEN_ONE }) })
    .last();

  await pack.getByRole("button", { name: OPEN_ONE }).click();

  await expect(page.getByText(SPENT_LINE)).toBeVisible();
  await expect(page.getByText(DRAWN_CARD)).toBeVisible();

  // And the collection has it.
  await page.goto("/collection");
  await expect(page.getByText("Test card")).toBeVisible();

  expect(await balanceOnStore(page)).toBe(earned - 4);
});
