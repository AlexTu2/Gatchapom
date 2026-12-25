"use server";

import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import { revalidatePath } from "next/cache";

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

export const PREFERENCE_RANGES = {
  workMinutes: { min: 10, max: 60 },
  shortBreakMinutes: { min: 1, max: 30 },
  longBreakMinutes: { min: 5, max: 60 },
  volume: { min: 0, max: 100 },
} as const;

type Preferences = {
  [K in keyof typeof PREFERENCE_RANGES]: number;
};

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

  revalidatePath("/settings");
  revalidatePath("/focus");
  return { ok: true };
}
