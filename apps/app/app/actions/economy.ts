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
import { revalidatePath } from "next/cache";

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
    throw error;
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
    const opened = await withUser(userId, (tx) =>
      openPacks(tx, userId, packId, packCount)
    );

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
      })),
    };
  });

  revalidatePath("/");
  return result;
}
