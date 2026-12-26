import { randomInt } from "node:crypto";
import type { LedgerReason, Rarity } from "./generated/client";
import { balanceWithin } from "./identity";
import type { Transaction } from "./scoped";

/**
 * The economy, server-side and nowhere else.
 *
 * Every function here takes a transaction that already has an identity set —
 * see `withUser` in ./scoped.ts — so row-level security is in force while they
 * run. None of them accepts an amount, a duration or a drawn sticker from the
 * caller: the amounts come from ECONOMY below, the clock comes from the
 * database row, and the draw comes from crypto.randomInt. That is the whole
 * difference from v1, where the browser decided all three and told the server.
 */

export const ECONOMY = {
  /** v1 let a localStorage flag make a "25 minute" session last 25 seconds. */
  minSessionMinutes: 10,
  maxSessionMinutes: 60,

  /**
   * Pay is proportional to length, unlike v1's flat 10 for a session of any
   * duration — which, with the dev switch on, meant 10 coins a minute.
   */
  coinsPer25Minutes: 10,

  /**
   * An *extra* payment, not a replacement. v1's bonus substituted 50 for the
   * 10, and because the interval was user-settable, an interval of 1 paid 50
   * every single session.
   */
  bonusCoins: 50,
  bonusEveryNthCompletion: 4,

  /**
   * How early a session may be completed, to absorb network and clock skew.
   * Anything earlier is refused outright rather than paid pro rata.
   */
  clockToleranceSeconds: 5,
} as const;

/** 10 coins per 25 minutes: 10 minutes pays 4, 25 pays 10, 60 pays 24. */
export function rewardForMinutes(minutes: number): number {
  return Math.round((minutes * ECONOMY.coinsPer25Minutes) / 25);
}

export function earnsBonus(completionNumber: number): boolean {
  return completionNumber % ECONOMY.bonusEveryNthCompletion === 0;
}

type EconomyErrorCode =
  | "SESSION_LENGTH_OUT_OF_RANGE"
  | "SESSION_ALREADY_RUNNING"
  | "SESSION_NOT_FOUND"
  | "SESSION_NOT_RUNNING"
  | "SESSION_NOT_FINISHED"
  | "PACK_NOT_FOUND"
  | "PACK_COUNT_OUT_OF_RANGE"
  | "PACK_EMPTY"
  | "INSUFFICIENT_FUNDS";

export class EconomyError extends Error {
  readonly code: EconomyErrorCode;

  constructor(code: EconomyErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "EconomyError";
  }
}

/**
 * Takes a row lock on the user before anything that spends or earns.
 *
 * v1's pack purchase read the balance from React state and wrote back
 * `balance - cost`, so two tabs, or a reward landing mid-purchase, produced a
 * wrong number. Serialising per user at the database makes that race
 * impossible rather than unlikely.
 */
async function lockUser(tx: Transaction, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
}

export async function startFocusSession(
  tx: Transaction,
  userId: string,
  plannedMinutes: number
) {
  if (
    !Number.isInteger(plannedMinutes) ||
    plannedMinutes < ECONOMY.minSessionMinutes ||
    plannedMinutes > ECONOMY.maxSessionMinutes
  ) {
    throw new EconomyError(
      "SESSION_LENGTH_OUT_OF_RANGE",
      `A session is ${ECONOMY.minSessionMinutes} to ${ECONOMY.maxSessionMinutes} minutes.`
    );
  }

  const running = await tx.focusSession.findFirst({
    where: { userId, state: "RUNNING" },
    select: { id: true },
  });

  if (running) {
    // A partial unique index also forbids this, so the check is a courteous
    // error rather than the thing keeping it true.
    throw new EconomyError("SESSION_ALREADY_RUNNING", "One session at a time.");
  }

  // The clock is the database's. Both stamps are derived from now() inside the
  // transaction, so nothing the client sends can shorten the wait.
  const [stamps] = await tx.$queryRaw<{ started_at: Date; earns_at: Date }[]>`
    SELECT now() AS started_at,
           now() + make_interval(mins => ${plannedMinutes}::int) AS earns_at
  `;

  // Two tabs rendered with no session running both pass the check above:
  // separate transactions, so neither sees the other's uncommitted insert.
  // `focus_session_one_running_per_user` is what actually stops the second,
  // and it stops it with a unique-violation, which would reach the browser as
  // an unhandled rejection rather than as the sentence written above. So the
  // index's refusal is translated into the same EconomyError the check raises.
  try {
    return await createRunningSession(tx, userId, plannedMinutes, stamps);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new EconomyError(
        "SESSION_ALREADY_RUNNING",
        "One session at a time."
      );
    }

    throw error;
  }
}

/** Prisma P2002, or the raw 23505 underneath it. */
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const code = (error as { code?: unknown }).code;
  return code === "P2002" || code === "23505";
}

function createRunningSession(
  tx: Transaction,
  userId: string,
  plannedMinutes: number,
  stamps: { earns_at: Date; started_at: Date }
) {
  return tx.focusSession.create({
    data: {
      userId,
      plannedMinutes,
      startedAt: stamps.started_at,
      earnsAt: stamps.earns_at,
    },
    select: {
      id: true,
      startedAt: true,
      earnsAt: true,
      plannedMinutes: true,
      state: true,
    },
  });
}

export async function abandonFocusSession(
  tx: Transaction,
  userId: string,
  sessionId: string
) {
  // The same lock completeFocusSession and openPacks take, in the same order.
  // Without it the two did not exclude each other, and an arranged collision
  // produced a session both abandoned and paid: "Give up" in one tab and
  // "Collect" in another, each returning success, the user told they earned
  // nothing and credited anyway.
  await lockUser(tx, userId);

  const session = await tx.focusSession.findFirst({
    where: { id: sessionId, userId },
    select: { state: true },
  });

  if (!session) {
    throw new EconomyError("SESSION_NOT_FOUND", "No such session.");
  }
  if (session.state !== "RUNNING") {
    throw new EconomyError("SESSION_NOT_RUNNING", "That session has ended.");
  }

  // The database's clock again, so an abandoned session cannot be stamped as
  // having ended before it started by a client with a wrong clock.
  const [stamp] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;

  // No ledger row: an abandoned session earns nothing.
  return tx.focusSession.update({
    where: { id: sessionId },
    data: { state: "ABANDONED", endedAt: stamp.now },
    select: { id: true, state: true },
  });
}

export async function completeFocusSession(
  tx: Transaction,
  userId: string,
  sessionId: string
) {
  await lockUser(tx, userId);

  const session = await tx.focusSession.findFirst({
    where: { id: sessionId, userId },
    select: { id: true, state: true, earnsAt: true, plannedMinutes: true },
  });

  if (!session) {
    throw new EconomyError("SESSION_NOT_FOUND", "No such session.");
  }
  if (session.state !== "RUNNING") {
    throw new EconomyError("SESSION_NOT_RUNNING", "That session has ended.");
  }

  // Compared against the database's clock, not the caller's, and against the
  // `earns_at` the database itself stamped when the session started.
  const [timing] = await tx.$queryRaw<{ too_early: boolean; now: Date }[]>`
    SELECT now() < ${session.earnsAt}::timestamptz
             - make_interval(secs => ${ECONOMY.clockToleranceSeconds}::int) AS too_early,
           now() AS now
  `;

  if (timing.too_early) {
    throw new EconomyError(
      "SESSION_NOT_FINISHED",
      "That session has not finished yet."
    );
  }

  // Counted, not incremented. It used to come from user.completed_sessions,
  // which was in the application role's UPDATE grant — so setting that column
  // to 3 before every completion paid the 50-coin bonus every time, which is
  // the same lever v1 had under a different name. The column is a cache kept
  // by a trigger now, and `focus_session_update_own` requires this number to
  // be exactly one more than the sessions already completed, so it is the
  // database that decides it.
  const completionNumber =
    1 +
    (await tx.focusSession.count({
      where: { userId, state: "COMPLETED" },
    }));

  await tx.focusSession.update({
    where: { id: sessionId },
    data: {
      state: "COMPLETED",
      endedAt: timing.now,
      completionNumber,
    },
  });

  const reward = rewardForMinutes(session.plannedMinutes);
  const entries: { reason: LedgerReason; delta: number }[] = [
    { reason: "SESSION_REWARD", delta: reward },
  ];

  if (earnsBonus(completionNumber)) {
    entries.push({ reason: "STREAK_BONUS", delta: ECONOMY.bonusCoins });
  }

  for (const entry of entries) {
    await tx.ledgerEntry.create({
      data: {
        userId,
        delta: entry.delta,
        reason: entry.reason,
        focusSessionId: sessionId,
      },
    });
  }

  return {
    sessionId,
    completionNumber,
    reward,
    bonus: earnsBonus(completionNumber) ? ECONOMY.bonusCoins : 0,
    earned: entries.reduce((total, entry) => total + entry.delta, 0),
    balance: await balanceWithin(tx, userId),
  };
}

interface Candidate {
  id: string;
  weight: number;
}

/** What an opening drew, in the order it drew it. */
export interface DrawnCard {
  imageKey: string;
  name: string;
  openingId: string;
  position: number;
  rarity: Rarity;
  soundKey: string | null;
  stickerId: string;
}

/**
 * Weighted draw. `random` is injectable so a test can pin it; production always
 * gets crypto.randomInt, never Math.random — v1 rolled in the browser with
 * Math.random and then told the server what it had won.
 */
export function drawSticker<T extends Candidate>(
  candidates: T[],
  random: (maxExclusive: number) => number = randomInt
): T {
  if (candidates.length === 0) {
    throw new EconomyError("PACK_EMPTY", "That pack has no stickers in it.");
  }

  const total = candidates.reduce(
    (sum, candidate) => sum + candidate.weight,
    0
  );
  let roll = random(total);

  for (const candidate of candidates) {
    roll -= candidate.weight;
    if (roll < 0) {
      return candidate;
    }
  }

  // Unreachable while every weight is positive, which a CHECK constraint
  // guarantees.
  return candidates.at(-1) as T;
}

export async function openPacks(
  tx: Transaction,
  userId: string,
  packId: string,
  packCount: number,
  random: (maxExclusive: number) => number = randomInt
) {
  if (!Number.isInteger(packCount) || packCount < 1 || packCount > 10) {
    throw new EconomyError(
      "PACK_COUNT_OUT_OF_RANGE",
      "Open between 1 and 10 packs at a time."
    );
  }

  await lockUser(tx, userId);

  const pack = await tx.pack.findFirst({
    where: { id: packId, active: true },
    select: {
      id: true,
      priceCoins: true,
      cardCount: true,
      stickers: {
        where: { active: true },
        select: {
          id: true,
          imageKey: true,
          name: true,
          rarity: true,
          soundKey: true,
          weight: true,
        },
      },
    },
  });

  if (!pack) {
    throw new EconomyError("PACK_NOT_FOUND", "No such pack.");
  }
  if (pack.stickers.length === 0) {
    throw new EconomyError("PACK_EMPTY", "That pack has no stickers in it.");
  }

  const cost = pack.priceCoins * packCount;
  const balance = await balanceWithin(tx, userId);

  if (balance < cost) {
    throw new EconomyError(
      "INSUFFICIENT_FUNDS",
      `That costs ${cost} and you have ${balance}.`
    );
  }

  // Everything is drawn before anything is written. The draw is pure, and
  // batching the writes one statement per table instead of two per card is
  // what keeps a large purchase inside Prisma's transaction budget: the
  // previous shape was 2 + 2 × cardCount sequential awaits per pack, so ten
  // ten-card packs meant 220 round trips over a serverless socket and a
  // P2028 "Transaction already closed" past the five-second default. This
  // shape is a fixed handful of statements plus one upsert per *distinct*
  // sticker, whatever the pack and card counts are.
  const plan = Array.from({ length: packCount }, () =>
    Array.from({ length: pack.cardCount }, (_unused, position) => ({
      card: drawSticker(pack.stickers, random),
      position,
    }))
  );

  // Every opening of the same pack is identical, so which returned id belongs
  // to which iteration does not matter — only that there are packCount of
  // them, each with its own ledger row.
  const created = await tx.packOpening.createManyAndReturn({
    data: Array.from({ length: packCount }, () => ({
      userId,
      packId: pack.id,
      paidCoins: pack.priceCoins,
    })),
    select: { id: true },
  });

  // One ledger row per opening, which is what the check constraint tying a
  // PACK_PURCHASE to an opening requires. Debits are negative by constraint.
  await tx.ledgerEntry.createMany({
    data: created.map((opening) => ({
      userId,
      delta: -pack.priceCoins,
      reason: "PACK_PURCHASE" as const,
      packOpeningId: opening.id,
    })),
  });

  const cards: {
    openingId: string;
    position: number;
    stickerId: string;
    userId: string;
  }[] = [];
  const drawn: DrawnCard[] = [];
  const increments = new Map<string, number>();

  for (const [index, opening] of created.entries()) {
    for (const { card, position } of plan[index] ?? []) {
      cards.push({
        openingId: opening.id,
        position,
        stickerId: card.id,
        userId,
      });
      drawn.push({
        imageKey: card.imageKey,
        name: card.name,
        openingId: opening.id,
        position,
        rarity: card.rarity,
        soundKey: card.soundKey,
        stickerId: card.id,
      });
      increments.set(card.id, (increments.get(card.id) ?? 0) + 1);
    }
  }

  // The draw is recorded, so an opening can be audited after the fact.
  await tx.packOpeningCard.createMany({ data: cards });

  for (const [stickerId, count] of increments) {
    await tx.userSticker.upsert({
      where: { userId_stickerId: { userId, stickerId } },
      create: { count, stickerId, userId },
      update: { count: { increment: count } },
    });
  }

  const openings = created.map((opening, index) => ({
    openingId: opening.id,
    stickerIds: (plan[index] ?? []).map(({ card }) => card.id),
  }));

  return {
    spent: cost,
    openings,
    drawn,
    balance: await balanceWithin(tx, userId),
  };
}
