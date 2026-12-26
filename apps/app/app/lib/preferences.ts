/**
 * The ranges the settings form offers, in a plain module.
 *
 * Not in the `"use server"` file next to the action that enforces them: a
 * server-action module may only export async functions, so a constant exported
 * from one becomes a server reference on the client rather than the object, and
 * `PREFERENCE_RANGES[field].min` reads as undefined. The action imports these
 * from here too, so the form and the check cannot disagree — and
 * `user_timer_preferences_range` holds the same numbers a third time, in the
 * database, which is the copy that is not a convention.
 */
export const PREFERENCE_RANGES = {
  workMinutes: { min: 10, max: 60 },
  shortBreakMinutes: { min: 1, max: 30 },
  longBreakMinutes: { min: 5, max: 60 },
  volume: { min: 0, max: 100 },
} as const;

export type Preferences = {
  [K in keyof typeof PREFERENCE_RANGES]: number;
};
