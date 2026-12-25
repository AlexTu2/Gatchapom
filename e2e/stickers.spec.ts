import { expect, test } from "@playwright/test";
import { admin, member, signIn } from "./helpers";

/**
 * PHASE 4 GATE — "A two-browser test shows a sent sticker in the second
 * browser and rejects an unowned one."
 *
 * UNRUN. No Clerk accounts and no deployment exist yet. See e2e/README.md.
 *
 * It depends on the Phase 3 spec having run first, because the sticker it
 * sends is one that spec drew. Run them in file order (`workers: 1` in the
 * config) or give the admin account a sticker some other way.
 */

const TEST_CARD = /Test card/;
const SENT_TEST_CARD = /sent\s+Test card/;
const OWNS_NOTHING = /You own no stickers yet/;

test("a sticker one person sends appears for the other", async ({
  browser,
}) => {
  const sender = await browser.newContext();
  const watcher = await browser.newContext();

  try {
    const senderPage = await sender.newPage();
    const watcherPage = await watcher.newPage();

    await signIn(senderPage, admin());
    await signIn(watcherPage, member());

    await senderPage.goto("/rooms/commons");
    await watcherPage.goto("/rooms/commons");

    const picker = senderPage.getByRole("button", { name: TEST_CARD });
    await expect(picker).toBeVisible();
    await picker.click();

    // The room polls every four seconds, so this is the thing to be patient
    // about rather than the thing to assert instantly.
    await expect(watcherPage.getByText(SENT_TEST_CARD)).toBeVisible({
      timeout: 30 * 1000,
    });
  } finally {
    await sender.close();
    await watcher.close();
  }
});

test("the second person is not offered a sticker they do not own", async ({
  page,
}) => {
  await signIn(page, member());
  await page.goto("/rooms/commons");

  // The composer offers only owned stickers, so for a member who owns none
  // there is no button to press — which is what this asserts. It is the weaker
  // half of the gate: it shows the UI does not offer the move, not that the
  // server would refuse it.
  //
  // The refusal itself is proved where it lives, against the database:
  // `message_sticker_is_owned_fk` is exercised in
  // packages/database/__tests__/chat.test.ts, which bypasses `postMessage`
  // entirely and inserts the row directly as the app role, so there is no
  // application code in the way of the constraint. A browser cannot make that
  // statement, because a browser cannot send a sticker id the page never gave
  // it without going around the page.
  await expect(page.getByText(OWNS_NOTHING)).toBeVisible();
  await expect(page.getByRole("button", { name: TEST_CARD })).toHaveCount(0);
});
