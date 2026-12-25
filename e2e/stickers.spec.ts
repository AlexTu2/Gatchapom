import { expect, test } from "@playwright/test";
import { admin, member, signIn } from "./helpers";

/**
 * PHASE 4 GATE — "A two-browser test shows a sent sticker in the second
 * browser and rejects an unowned one."
 *
 * Passing as of 2026-12-25, against a production build on localhost talking
 * to the Neon database. See e2e/README.md for what it needs.
 *
 * It needs the admin account to own at least one sticker, which the Phase 3
 * spec arranges. It does not depend on *which* sticker: it reads the picker
 * and uses whatever is there, so the two files share no names.
 */

const OWNS_NOTHING = /You own no stickers yet/;
const COUNT_SUFFIX = /\s*×\d+$/;

/**
 * The composer's sticker row, which is the `div` immediately after its form.
 * Structural rather than by role, because every sticker is a plain button
 * labelled with the sticker's own name and there is nothing else to key on.
 */
const STICKER_PICKER = "form + div > button";

test("a sticker one person sends appears for the other", async ({
  browser,
}) => {
  const senderContext = await browser.newContext();
  const watcherContext = await browser.newContext();

  try {
    const sender = await senderContext.newPage();
    const watcher = await watcherContext.newPage();

    await signIn(sender, admin());
    await signIn(watcher, member());

    await sender.goto("/rooms/commons");
    await watcher.goto("/rooms/commons");

    const first = sender.locator(STICKER_PICKER).first();
    await expect(first).toBeVisible();

    // Strip the "×3" a duplicate adds, leaving the name the room will print.
    const name = (await first.innerText()).replace(COUNT_SUFFIX, "").trim();

    await first.click();

    // The room polls every four seconds, so this is the thing to be patient
    // about rather than the thing to assert instantly.
    await expect(watcher.getByText(`sent ${name}`)).toBeVisible({
      timeout: 30 * 1000,
    });
  } finally {
    await senderContext.close();
    await watcherContext.close();
  }
});

test("a sticker the sender owns cannot be sent by someone who does not", async ({
  browser,
}) => {
  const senderContext = await browser.newContext();
  const watcherContext = await browser.newContext();

  try {
    const sender = await senderContext.newPage();
    const watcher = await watcherContext.newPage();

    await signIn(sender, admin());
    await signIn(watcher, member());

    await sender.goto("/rooms/commons");
    await watcher.goto("/rooms/commons");

    // The member owns nothing, so the composer offers them no sticker at all.
    // That is the honest state of the UI, and it is also why the attempt has
    // to be made around the UI rather than through it.
    await expect(watcher.getByText(OWNS_NOTHING)).toBeVisible();
    await expect(watcher.locator(STICKER_PICKER)).toHaveCount(0);

    // So: watch the admin send one, take the server action request they sent,
    // and replay it from the member's session. Same action, same sticker id,
    // different cookies.
    const [sent] = await Promise.all([
      sender.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          Boolean(request.headers()["next-action"])
      ),
      sender.locator(STICKER_PICKER).first().click(),
    ]);

    const headers = { ...sent.headers() };
    // The request context attaches the member's cookies; the admin's must go,
    // or this replays as the admin and proves nothing.
    for (const name of ["cookie", "content-length", "host", ":authority"]) {
      delete headers[name];
    }

    const body = sent.postData();
    expect(body).toBeTruthy();

    const replay = await watcherContext.request.post(sent.url(), {
      headers,
      data: body ?? "",
      failOnStatusCode: false,
    });

    // What must be true is that nothing was written. The action's own failure
    // arm comes back inside an RSC payload, which is not worth parsing; the
    // room is the evidence. `message_sticker_is_owned_fk` is what refuses it,
    // and it refuses in the database, so no amount of retrying this helps.
    const text = await replay.text();
    expect(text).not.toContain('"ok":true');

    await watcher.reload();
    await expect(
      watcher.locator("div", { hasText: "· you" }).filter({ hasText: "sent " })
    ).toHaveCount(0);
  } finally {
    await senderContext.close();
    await watcherContext.close();
  }
});
