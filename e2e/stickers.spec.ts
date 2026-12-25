import { expect, type Page, test } from "@playwright/test";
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

/**
 * How the two outcomes read inside the RSC payload the action replies with.
 * `STICKER_NOT_OWNED` is `postMessage`'s own refusal; the composite foreign
 * key onto `user_sticker` would refuse it a second time if that check were
 * ever removed, which `packages/database/__tests__/chat.test.ts` is what
 * proves.
 */
const OK = '"ok":true';
const REFUSAL = "STICKER_NOT_OWNED";

/**
 * The viewer's own sticker messages. "· you" is how the transcript marks them,
 * so this says "sent by whoever is looking" and means a different set in each
 * of the two browsers.
 *
 * It matches the ancestors that contain a message as well as the message row
 * itself, which is why it is only ever used as a count to compare against
 * another count, or asserted to be zero.
 */
function ownMessages(page: Page) {
  return page.locator("div", { hasText: "· you" }).filter({ hasText: "sent " });
}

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

    // Counted, not merely looked for. Nothing is torn down between runs, so
    // yesterday's identical line is still in the room — asserting that one is
    // visible would pass without anything being sent today, and asserting
    // that exactly one is would fail on the second run for the opposite
    // reason. What this gate is about is that the second browser sees one
    // more than it saw a moment ago.
    const line = watcher.getByText(`sent ${name}`);
    const before = await line.count();

    await first.click();

    // The room polls every four seconds, so this is the thing to be patient
    // about rather than the thing to assert instantly.
    await expect(line).toHaveCount(before + 1, { timeout: 30 * 1000 });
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

    // Prove the replay itself works before reading anything into its silence.
    // A request that never reached the action — bounced to sign-in, missing a
    // header Next needs, addressed at an action id that moved — also writes
    // nothing, and would pass the assertion below while testing nothing at
    // all. So the same captured request goes back from the admin's own
    // context first, where it must post a second sticker.
    const sentByMe = ownMessages(sender);
    await sender.reload();
    const before = await sentByMe.count();

    // `maxRedirects: 0` on both, because the request context follows redirects
    // by default and a bounce to the sign-in page would arrive here as a 200
    // from a page that never ran the action at all.
    const control = await senderContext.request.post(sent.url(), {
      data: body ?? "",
      failOnStatusCode: false,
      headers,
      maxRedirects: 0,
    });

    expect(control.status()).toBe(200);
    // Not only that it worked: this is also what proves the string the member
    // is checked against below is the shape the payload really uses.
    expect(await control.text()).toContain(OK);
    await sender.reload();
    await expect(sentByMe).toHaveCount(before + 1);

    // Now the same request from the member, who owns nothing.
    const replay = await watcherContext.request.post(sent.url(), {
      data: body ?? "",
      failOnStatusCode: false,
      headers,
      maxRedirects: 0,
    });

    expect(replay.status()).toBe(200);

    const text = await replay.text();

    // Named, not merely "not ok". The action answers an unauthenticated call
    // with `UNAUTHENTICATED` and a 200 as well, so without this the test would
    // pass just as happily if the member's cookies had never been attached —
    // and would then be proving nothing about ownership.
    expect(text).toContain(REFUSAL);
    expect(text).not.toContain(OK);

    await watcher.reload();
    await expect(ownMessages(watcher)).toHaveCount(0);
  } finally {
    await senderContext.close();
    await watcherContext.close();
  }
});
