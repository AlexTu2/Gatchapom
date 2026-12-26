"use server";

import { auth } from "@repo/auth/server";
import {
  abandonFocusSession,
  completeFocusSession,
  EconomyError,
  openPacks,
  startFocusSession,
} from "@repo/database/economy";
import { withUser } from "@repo/database/scoped";
import { log } from "@repo/observability/log";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { assetUrl } from "@/app/lib/themes";

/**
 * The only way in. Note what these actions do not accept: no amount, no
 * duration beyond a requested length the server range-checks, no finish time
 * and no drawn sticker. v1 took all four from the browser.
 *
 * The identity is Clerk's, read here and never passed in by the caller, so a
 * client cannot act as another user even if it asks to.
 */

type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

async function asCurrentUser<T>(
  run: (userId: string) => Promise<T>
): Promise<Result<T>> {
  const { userId } = await auth();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
  }

  try {
    return { ok: true, data: await run(userId) };
  } catch (error) {
    // Economy rules are expected outcomes a UI should show, not crashes.
    if (error instanceof EconomyError) {
      return { ok: false, code: error.code, message: error.message };
    }

    // Next's own control flow (redirect, notFound) travels as a thrown value
    // and must keep travelling.
    unstable_rethrow(error);

    // Everything else used to be rethrown, which meant the caller's
    // `result.ok` contract quietly did not cover it: a unique violation, a
    // pool timeout, a closed transaction or the `row_security_active` guard
    // all reached the browser as an unhandled rejection, and every client
    // here awaits the result without a try. A sentence plus a log line is
    // worse than a specific message and much better than an error boundary.
    log.error("economy action failed", { error, userId });

    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Something went wrong. Try again in a moment.",
    };
  }
}

export async function startSession(plannedMinutes: number) {
  const result = await asCurrentUser((userId) =>
    withUser(userId, (tx) => startFocusSession(tx, userId, plannedMinutes))
  );

  revalidatePath("/");
  return result;
}

export async function completeSession(sessionId: string) {
  const result = await asCurrentUser((userId) =>
    withUser(userId, (tx) => completeFocusSession(tx, userId, sessionId))
  );

  revalidatePath("/");
  return result;
}

export async function abandonSession(sessionId: string) {
  const result = await asCurrentUser((userId) =>
    withUser(userId, (tx) => abandonFocusSession(tx, userId, sessionId))
  );

  revalidatePath("/");
  return result;
}

export async function buyPacks(packId: string, packCount: number) {
  const result = await asCurrentUser(async (userId) => {
    const opened = await withUser(userId, async (tx) => {
      const result = await openPacks(tx, userId, packId, packCount);

      // The theme follows the pack: opening one is how you start wearing it.
      // Same transaction as the purchase, so a refused purchase changes
      // nothing, and after it rather than before so a pack that does not
      // exist is turned away by openPacks and not by a foreign key.
      await tx.user.update({
        where: { id: userId },
        data: { currentPackId: packId },
        select: { id: true },
      });

      return result;
    });

    // Only what the page shows, and nothing it is given is ever accepted back.
    // The key is the server's own coordinate for the card — its opening and the
    // position within it — because a pack can legitimately draw the same
    // sticker twice and the name alone would not distinguish them.
    return {
      spent: opened.spent,
      balance: opened.balance,
      drawn: opened.drawn.map((card) => ({
        key: `${card.openingId}:${card.position}`,
        name: card.name,
        rarity: card.rarity as string,
        image: assetUrl(card.imageKey),
        sound: assetUrl(card.soundKey),
      })),
    };
  });

  // Four routes change when a pack is opened. `staleTimes.dynamic` is 0, so a
  // normal link navigation refetches anyway — but Back and Forward restore
  // from the history cache regardless, and without these a sticker bought
  // from /store is missing when you go Back to /collection.
  // The layout as well, because the theme it wears may just have changed.
  revalidatePath("/", "layout");
  revalidatePath("/store");
  revalidatePath("/collection");
  revalidatePath("/focus");
  return result;
}
