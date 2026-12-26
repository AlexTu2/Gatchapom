"use server";

import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import { log } from "@repo/observability/log";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { PREFERENCE_RANGES, type Preferences } from "@/app/lib/preferences";

/**
 * Timer preferences, and nothing load-bearing.
 *
 * These four columns decide what the Focus page *suggests*. They do not decide
 * what a session earns, how long it runs, or when the bonus falls — all three
 * of those are the server's, and `focus_session.planned_minutes` carries its own
 * 10-to-60 range check besides. That separation is the whole point: v1's
 * equivalent setting was load-bearing, and a `longBreakInterval` of 1 paid the
 * 50-coin bonus every single session.
 *
 * The ranges are checked here so the form can say what is wrong, and again by
 * `user_timer_preferences_range` so that saying it is not the only thing
 * stopping it.
 */

type Result =
  | { ok: true }
  | { ok: false; code: string; message: string; field?: string };

export async function savePreferences(input: Preferences): Promise<Result> {
  const { userId } = await auth();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
  }

  for (const [field, range] of Object.entries(PREFERENCE_RANGES)) {
    const value = input[field as keyof Preferences];

    if (!Number.isInteger(value) || value < range.min || value > range.max) {
      return {
        ok: false,
        code: "OUT_OF_RANGE",
        field,
        message: `${field} must be a whole number from ${range.min} to ${range.max}.`,
      };
    }
  }

  try {
    await withUser(userId, (tx) =>
      tx.user.update({
        where: { id: userId },
        // Named one by one rather than spread, so a field added to the form
        // cannot reach a column by accident. `role` is not grantable to this
        // connection at all, which is the lock that does not depend on this.
        data: {
          workMinutes: input.workMinutes,
          shortBreakMinutes: input.shortBreakMinutes,
          longBreakMinutes: input.longBreakMinutes,
          volume: input.volume,
        },
        select: { id: true },
      })
    );
  } catch (error) {
    unstable_rethrow(error);
    // The caller awaits this result without a try, so a pool timeout or the
    // `row_security_active` guard must arrive as a failure arm, not as an
    // unhandled rejection.
    log.error("savePreferences failed", { error, userId });

    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Something went wrong. Try again in a moment.",
    };
  }

  revalidatePath("/settings");
  revalidatePath("/focus");
  return { ok: true };
}

/**
 * Wear a pack's theme, or none.
 *
 * Presentation only. The pack id is the caller's, and that is fine: the worst
 * a made-up one does is fail the foreign key, and a real one buys nothing —
 * it changes colours and music, not a balance or a collection.
 */
export async function wearPack(packId: string | null): Promise<Result> {
  const { userId } = await auth();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
  }

  if (packId !== null && (typeof packId !== "string" || packId.length > 64)) {
    return { ok: false, code: "PACK_NOT_FOUND", message: "No such pack." };
  }

  try {
    const found = await withUser(userId, async (tx) => {
      if (packId !== null) {
        const pack = await tx.pack.findFirst({
          where: { id: packId, active: true },
          select: { id: true },
        });

        if (!pack) {
          return false;
        }
      }

      await tx.user.update({
        where: { id: userId },
        data: { currentPackId: packId },
        select: { id: true },
      });
      return true;
    });

    if (!found) {
      return { ok: false, code: "PACK_NOT_FOUND", message: "No such pack." };
    }
  } catch (error) {
    unstable_rethrow(error);
    log.error("wearPack failed", { error, userId });

    return {
      ok: false,
      code: "UNAVAILABLE",
      message: "Something went wrong. Try again in a moment.",
    };
  }

  // Every page sits inside the layout that wears the theme.
  revalidatePath("/", "layout");
  return { ok: true };
}
