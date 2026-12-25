/**
 * The economy, tested against a migrated Postgres with row-level security in
 * force and the domain code running as the application role.
 *
 * Each of v1's economic flaws has a test here asserting it cannot recur, named
 * so a failure says which one came back.
 */

import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  abandonFocusSession,
  completeFocusSession,
  drawSticker,
  ECONOMY,
  EconomyError,
  earnsBonus,
  openPacks,
  rewardForMinutes,
  startFocusSession,
} from "../economy";
import type { PrismaClient } from "../generated/client";
import {
  adminUrl,
  appClient,
  grantAppLogin,
  revokeAppLogin,
  withUser,
} from "./helpers/app-client";

// Hoisted: biome objects to compiling a pattern inside an assertion.
const SESSION_LENGTH_RANGE_ERROR = /10 to 60 minutes/;
const NO_SUCH_SESSION_ERROR = /No such session/;
const ONE_SESSION_AT_A_TIME_ERROR = /One session at a time/;
const PACK_COUNT_RANGE_ERROR = /between 1 and 10/;
const NO_FUNDS_ERROR = /costs 100 and you have 0/;
const SHORT_BY_TEN_ERROR = /costs 100 and you have 90/;
const HAS_ENDED_ERROR = /has ended/;
const HAS_NOT_FINISHED_ERROR = /has not finished/;

let admin: Client;
let prisma: PrismaClient;

const USER = `user_econ_${randomUUID()}`;
const OTHER = `user_other_${randomUUID()}`;
const RACER = `user_race_${randomUUID()}`;
const BULK = `user_bulk_${randomUUID()}`;
let packId: string;
let stickerIds: string[];
/** A pack of four, so a single opening can draw the same sticker twice. */
let multiPackId: string;
let multiStickerIds: string[];

/** Seeds a balance the only legitimate way: as an administrative adjustment. */
async function credit(userId: string, amount: number): Promise<void> {
  await admin.query(
    `INSERT INTO "ledger_entry" (user_id, delta, reason) VALUES ($1, $2, 'ADMIN_ADJUSTMENT')`,
    [userId, amount]
  );
}

/**
 * Winds a running session's clock back so a completion can be tested without
 * waiting ten real minutes. Done over the privileged connection, i.e. something
 * the application itself cannot do — which is the point.
 */
async function makeSessionDue(sessionId: string): Promise<void> {
  await admin.query(
    `UPDATE "focus_session" SET earns_at = now() - interval '1 second' WHERE id = $1`,
    [sessionId]
  );
}

async function balance(userId: string): Promise<number> {
  const { rows } = await admin.query<{ balance: string | null }>(
    `SELECT sum(delta)::text AS balance FROM "ledger_entry" WHERE user_id = $1`,
    [userId]
  );

  return Number(rows[0].balance ?? 0);
}

beforeAll(async () => {
  admin = new Client({ connectionString: adminUrl() });
  await admin.connect();

  const password = await grantAppLogin(admin);
  prisma = appClient(password);

  await admin.query(
    `INSERT INTO "user" (id, role, updated_at)
     VALUES ($1, 'MEMBER', now()), ($2, 'MEMBER', now()),
            ($3, 'MEMBER', now()), ($4, 'MEMBER', now())`,
    [USER, OTHER, RACER, BULK]
  );

  packId = randomUUID();
  await admin.query(
    `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
     VALUES ($1, $2, 'Starter', 100, 1, now())`,
    [packId, `starter_${packId.slice(0, 8)}`]
  );

  stickerIds = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, id] of stickerIds.entries()) {
    await admin.query(
      `INSERT INTO "sticker" (id, pack_id, code, name, rarity, weight, image_key, updated_at)
       VALUES ($1, $2, $3, $4, 'COMMON', $5, $6, now())`,
      [
        id,
        packId,
        `sticker_${id.slice(0, 8)}`,
        `Sticker ${index + 1}`,
        index + 1,
        `stickers/${id}.png`,
      ]
    );
  }

  // A second pack, four cards to an opening and two stickers in it, so one
  // purchase can draw the same sticker more than once. The starter pack has
  // card_count 1, which never exercises the per-card position range or the
  // batching of repeats into a single upsert.
  multiPackId = randomUUID();
  await admin.query(
    `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
     VALUES ($1, $2, 'Four at a time', 40, 4, now())`,
    [multiPackId, `four_${multiPackId.slice(0, 8)}`]
  );

  multiStickerIds = [randomUUID(), randomUUID()];
  for (const [index, id] of multiStickerIds.entries()) {
    await admin.query(
      `INSERT INTO "sticker" (id, pack_id, code, name, rarity, weight, image_key, updated_at)
       VALUES ($1, $2, $3, $4, 'COMMON', 1, $5, now())`,
      [
        id,
        multiPackId,
        `four_sticker_${id.slice(0, 8)}`,
        `Four ${index + 1}`,
        `stickers/${id}.png`,
      ]
    );
  }
});

afterAll(async () => {
  await prisma?.$disconnect();

  if (admin) {
    // Users first: their openings, drawn cards and ledger rows go with them by
    // cascade. Stickers cannot be removed while a drawn card still references
    // one — that foreign key is ON DELETE RESTRICT so a past opening stays
    // auditable — so the catalogue has to come second.
    await admin.query(`DELETE FROM "user" WHERE id = ANY($1)`, [
      [USER, OTHER, RACER, BULK],
    ]);
    await admin.query(`DELETE FROM "sticker" WHERE pack_id = ANY($1)`, [
      [packId, multiPackId],
    ]);
    await admin.query(`DELETE FROM "pack" WHERE id = ANY($1)`, [
      [packId, multiPackId],
    ]);
    await revokeAppLogin(admin);
    await admin.end();
  }
});

type Attempt =
  | { status: "fulfilled"; error?: undefined }
  | { status: "rejected"; error: unknown };

const asFulfilled = (): Attempt => ({ status: "fulfilled" });
const asRejected = (error: unknown): Attempt => ({
  status: "rejected",
  error,
});

/**
 * Waits until Postgres reports `count` ungranted lock requests. Polling the
 * database beats sleeping a guessed number of milliseconds: it is the database,
 * not the test, that decides when the two requests are contending.
 *
 * pg_locks and not pg_stat_activity, which hides other sessions' wait_event
 * from a role without pg_read_all_stats. The migrate role here is a superuser
 * and Neon's is not, so reading the wait that way passed locally and timed out
 * against a database owned by an ordinary role.
 */
async function waitForBlockedBackends(
  count: number,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const { rows } = await admin.query<{ blocked: string }>(
      "SELECT count(*)::text AS blocked FROM pg_locks WHERE NOT granted"
    );

    if (Number(rows[0].blocked) >= count) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("payout arithmetic", () => {
  it("pays by the minute rather than a flat rate", () => {
    // v1 paid a flat 10 for a session of any length, so with the dev switch on
    // a 25-second "session" earned the same as 25 minutes.
    expect(rewardForMinutes(10)).toBe(4);
    expect(rewardForMinutes(25)).toBe(10);
    expect(rewardForMinutes(50)).toBe(20);
    expect(rewardForMinutes(60)).toBe(24);
  });

  it("pays the bonus on every fourth completion and no other", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(earnsBonus)).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
      false,
      true,
    ]);
  });
});

describe("the draw", () => {
  it("honours weights", () => {
    const candidates = [
      { id: "a", weight: 1 },
      { id: "b", weight: 2 },
      { id: "c", weight: 7 },
    ];

    // Total weight 10: roll 0 lands in a, 1-2 in b, 3-9 in c.
    expect(drawSticker(candidates, () => 0).id).toBe("a");
    expect(drawSticker(candidates, () => 1).id).toBe("b");
    expect(drawSticker(candidates, () => 2).id).toBe("b");
    expect(drawSticker(candidates, () => 3).id).toBe("c");
    expect(drawSticker(candidates, () => 9).id).toBe("c");
  });

  it("refuses to draw from an empty pack", () => {
    expect(() => drawSticker([])).toThrow(EconomyError);
  });
});

describe("starting a session", () => {
  it("refuses a length outside the allowed range", async () => {
    for (const minutes of [0, 9, 61, 1440]) {
      await expect(
        withUser(prisma, USER, (tx) => startFocusSession(tx, USER, minutes))
      ).rejects.toThrow(SESSION_LENGTH_RANGE_ERROR);
    }
  });

  it("stamps the clock itself", async () => {
    const session = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );

    const elapsed = session.earnsAt.getTime() - session.startedAt.getTime();
    expect(elapsed).toBe(25 * 60 * 1000);
    expect(session.state).toBe("RUNNING");

    await admin.query(`DELETE FROM "focus_session" WHERE id = $1`, [
      session.id,
    ]);
  });

  it("allows only one running session per user", async () => {
    const first = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );

    await expect(
      withUser(prisma, USER, (tx) => startFocusSession(tx, USER, 25))
    ).rejects.toThrow(ONE_SESSION_AT_A_TIME_ERROR);

    await admin.query(`DELETE FROM "focus_session" WHERE id = $1`, [first.id]);
  });
});

describe("abandoning a session", () => {
  it("ends the session, pays nothing, and frees the slot", async () => {
    const session = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );

    const abandoned = await withUser(prisma, USER, (tx) =>
      abandonFocusSession(tx, USER, session.id)
    );
    expect(abandoned.state).toBe("ABANDONED");
    expect(await balance(USER)).toBe(0);

    // No completion number, and the ended_at the database stamped is not
    // before the start — the hardening migration grants UPDATE on exactly
    // these three columns and nothing else, so this is the whole write.
    const { rows } = await admin.query<{
      completion_number: number | null;
      ended_after_start: boolean;
    }>(
      `SELECT completion_number, ended_at >= started_at AS ended_after_start
       FROM "focus_session" WHERE id = $1`,
      [session.id]
    );
    expect(rows[0]).toEqual({
      completion_number: null,
      ended_after_start: true,
    });

    // The partial unique index only covers RUNNING rows, so a new session is
    // allowed straight away.
    const next = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );
    expect(next.state).toBe("RUNNING");

    await admin.query(`DELETE FROM "focus_session" WHERE id = ANY($1)`, [
      [session.id, next.id],
    ]);
  });

  it("refuses to abandon a session twice, or someone else's", async () => {
    const session = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );
    await withUser(prisma, USER, (tx) =>
      abandonFocusSession(tx, USER, session.id)
    );

    await expect(
      withUser(prisma, USER, (tx) => abandonFocusSession(tx, USER, session.id))
    ).rejects.toThrow(HAS_ENDED_ERROR);

    const theirs = await withUser(prisma, OTHER, (tx) =>
      startFocusSession(tx, OTHER, 25)
    );
    await expect(
      withUser(prisma, USER, (tx) => abandonFocusSession(tx, USER, theirs.id))
    ).rejects.toThrow(NO_SUCH_SESSION_ERROR);

    await admin.query(`DELETE FROM "focus_session" WHERE id = ANY($1)`, [
      [session.id, theirs.id],
    ]);
  });
});

describe("completing a session", () => {
  it("refuses to pay a session that has not finished", async () => {
    // This is v1's dev switch, which turned 25 minutes into 25 seconds and paid
    // in full. Here the deadline is the one the database stamped.
    const session = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );

    await expect(
      withUser(prisma, USER, (tx) => completeFocusSession(tx, USER, session.id))
    ).rejects.toThrow(HAS_NOT_FINISHED_ERROR);

    expect(await balance(USER)).toBe(0);

    await admin.query(`DELETE FROM "focus_session" WHERE id = $1`, [
      session.id,
    ]);
  });

  it("pays once the session is due, and records why", async () => {
    const session = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );
    await makeSessionDue(session.id);

    const result = await withUser(prisma, USER, (tx) =>
      completeFocusSession(tx, USER, session.id)
    );

    expect(result.reward).toBe(10);
    expect(result.bonus).toBe(0);
    expect(result.completionNumber).toBe(1);
    expect(await balance(USER)).toBe(10);

    const { rows } = await admin.query<{ reason: string; delta: number }>(
      `SELECT reason, delta FROM "ledger_entry" WHERE focus_session_id = $1`,
      [session.id]
    );
    expect(rows).toEqual([{ reason: "SESSION_REWARD", delta: 10 }]);
  });

  it("cannot be paid twice for the same session", async () => {
    const { rows } = await admin.query<{ id: string }>(
      `SELECT id FROM "focus_session" WHERE user_id = $1 AND state = 'COMPLETED' LIMIT 1`,
      [USER]
    );
    const completed = rows[0].id;

    await expect(
      withUser(prisma, USER, (tx) => completeFocusSession(tx, USER, completed))
    ).rejects.toThrow(HAS_ENDED_ERROR);
  });

  it("adds the bonus to the fourth reward instead of replacing it", async () => {
    // v1 substituted 50 for the 10. The plan's rule is a bonus, so the fourth
    // completion is worth reward + 50, as two separate ledger rows.
    let last: Awaited<ReturnType<typeof completeFocusSession>> | undefined;

    for (let index = 0; index < 3; index++) {
      const session = await withUser(prisma, USER, (tx) =>
        startFocusSession(tx, USER, 25)
      );
      await makeSessionDue(session.id);
      last = await withUser(prisma, USER, (tx) =>
        completeFocusSession(tx, USER, session.id)
      );
    }

    expect(last?.completionNumber).toBe(4);
    expect(last?.reward).toBe(10);
    expect(last?.bonus).toBe(ECONOMY.bonusCoins);
    expect(last?.earned).toBe(60);

    const { rows } = await admin.query<{ reason: string }>(
      `SELECT reason FROM "ledger_entry" WHERE focus_session_id = $1 ORDER BY reason`,
      [last?.sessionId]
    );
    expect(rows.map((row) => row.reason)).toEqual([
      "SESSION_REWARD",
      "STREAK_BONUS",
    ]);

    // 4 sessions at 10, plus one 50 bonus.
    expect(await balance(USER)).toBe(90);
  });

  it("cannot complete a session belonging to someone else", async () => {
    const theirs = await withUser(prisma, OTHER, (tx) =>
      startFocusSession(tx, OTHER, 25)
    );
    await makeSessionDue(theirs.id);

    await expect(
      withUser(prisma, USER, (tx) => completeFocusSession(tx, USER, theirs.id))
    ).rejects.toThrow(NO_SUCH_SESSION_ERROR);

    expect(await balance(OTHER)).toBe(0);
  });
});

describe("opening packs", () => {
  it("refuses more packs than the balance covers", async () => {
    // Balance is 90 at this point; one pack costs 100.
    await expect(
      withUser(prisma, USER, (tx) => openPacks(tx, USER, packId, 1))
    ).rejects.toThrow(SHORT_BY_TEN_ERROR);
  });

  it("refuses a pack count outside the allowed range", async () => {
    for (const count of [0, 11, 100]) {
      await expect(
        withUser(prisma, USER, (tx) => openPacks(tx, USER, packId, count))
      ).rejects.toThrow(PACK_COUNT_RANGE_ERROR);
    }
  });

  it("debits exactly the price and records every card drawn", async () => {
    await credit(USER, 210); // balance 300, enough for three packs

    const result = await withUser(prisma, USER, (tx) =>
      openPacks(tx, USER, packId, 3, () => 0)
    );

    expect(result.spent).toBe(300);
    expect(result.balance).toBe(0);
    expect(result.openings).toHaveLength(3);
    expect(await balance(USER)).toBe(0);

    // One purchase row per opening, each a debit.
    const { rows: debits } = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "ledger_entry"
       WHERE user_id = $1 AND reason = 'PACK_PURCHASE' AND delta = -100`,
      [USER]
    );
    expect(debits[0].count).toBe("3");

    // The pinned roll of 0 always lands on the lowest-weighted sticker, so the
    // collection must show exactly three of that one and nothing else.
    const { rows: owned } = await admin.query<{
      sticker_id: string;
      count: number;
    }>(`SELECT sticker_id, count FROM "user_sticker" WHERE user_id = $1`, [
      USER,
    ]);
    expect(owned).toEqual([{ sticker_id: stickerIds[0], count: 3 }]);

    const { rows: cards } = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "pack_opening_card" WHERE user_id = $1`,
      [USER]
    );
    expect(cards[0].count).toBe("3");
  });

  it("folds repeats of one sticker into a single row, not one per card", async () => {
    await credit(BULK, 80); // two packs of four at forty each

    // Every roll lands on the first sticker, so eight cards are eight copies
    // of one sticker. The upsert loop runs once per *distinct* sticker, and
    // the increment it passes is the number of cards — which is the part no
    // test reached while every pack held one card.
    const result = await withUser(prisma, BULK, (tx) =>
      openPacks(tx, BULK, multiPackId, 2, () => 0)
    );

    expect(result.spent).toBe(80);
    expect(result.balance).toBe(0);
    expect(result.drawn).toHaveLength(8);
    expect(
      result.openings.every((opening) => opening.stickerIds.length === 4)
    ).toBe(true);

    // Which sticker a roll of 0 lands on depends on the order Postgres
    // returns the pack's stickers in, which nothing here pins — so this
    // asserts the shape, which is the claim: one row carrying all eight,
    // rather than eight rows or a row of one.
    const { rows: owned } = await admin.query<{
      count: number;
      sticker_id: string;
    }>(`SELECT sticker_id, count FROM "user_sticker" WHERE user_id = $1`, [
      BULK,
    ]);
    expect(owned).toHaveLength(1);
    expect(owned[0].count).toBe(8);
    expect(multiStickerIds).toContain(owned[0].sticker_id);

    // user_sticker_insert_own caps `count` at the number of cards actually
    // drawn, so a row of 8 is only legal because 8 cards were recorded.
    const { rows: cards } = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "pack_opening_card" WHERE user_id = $1`,
      [BULK]
    );
    expect(cards[0].count).toBe("8");

    // Positions 0..3 in each opening, which pack_opening_card_insert_own
    // requires against the pack's own card_count.
    const { rows: positions } = await admin.query<{
      positions: string;
      opening_id: string;
    }>(
      `SELECT opening_id, string_agg(position::text, ',' ORDER BY position) AS positions
       FROM "pack_opening_card" WHERE user_id = $1 GROUP BY opening_id`,
      [BULK]
    );
    expect(positions).toHaveLength(2);
    expect(positions.every((row) => row.positions === "0,1,2,3")).toBe(true);
  });

  it("counts each distinct sticker separately when a draw mixes them", async () => {
    await credit(BULK, 40);

    // Alternating rolls over two equally weighted stickers: positions 0 and 2
    // take the first, 1 and 3 the second. Two rows, two apiece, from one
    // opening — the case a Map keyed by sticker exists for.
    let roll = 0;
    const result = await withUser(prisma, BULK, (tx) =>
      openPacks(tx, BULK, multiPackId, 1, (maxExclusive) => {
        const value = roll % maxExclusive;
        roll += 1;
        return value;
      })
    );

    expect(result.drawn).toHaveLength(4);

    const { rows: owned } = await admin.query<{
      count: number;
      sticker_id: string;
    }>(`SELECT sticker_id, count FROM "user_sticker" WHERE user_id = $1`, [
      BULK,
    ]);

    // Two rows now, not one: whichever sticker took the eight of the previous
    // test has ten, the other has the two it drew here. Twelve cards, twelve
    // copies, two rows.
    expect(owned).toHaveLength(2);
    expect(owned.map((row) => row.count).sort((a, b) => a - b)).toEqual([
      2, 10,
    ]);

    const { rows: cards } = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "pack_opening_card" WHERE user_id = $1`,
      [BULK]
    );
    expect(cards[0].count).toBe("12");
  });

  it("cannot be opened on someone else's balance", async () => {
    await credit(OTHER, 500);

    await expect(
      withUser(prisma, USER, (tx) => openPacks(tx, USER, packId, 1))
    ).rejects.toThrow(NO_FUNDS_ERROR);

    expect(await balance(OTHER)).toBe(500);
  });

  it("spends the same coins only once when two requests arrive together", async () => {
    // This is the property `lockUser` exists for, and the only one that needs
    // real concurrency to show. v1 read the balance from React state and wrote
    // back `balance - cost`, so two tabs pressing Open at the same moment both
    // saw the old number.
    //
    // Racing two requests and hoping they collide is not a test: a pool that
    // has to open its second connection lets the first finish first, and the
    // suite then passes with no lock at all. So the collision is arranged. A
    // privileged connection holds the user row locked, both requests are fired
    // and the barrier is released only once the database itself reports two
    // backends waiting on a lock — which is the proof they are contending.
    // Exactly one pack's worth of coins, so a double spend has to overdraw.
    await credit(RACER, 100);

    const barrier = new Client({ connectionString: adminUrl() });
    await barrier.connect();
    await barrier.query("BEGIN");
    await barrier.query('SELECT id FROM "user" WHERE id = $1 FOR UPDATE', [
      RACER,
    ]);

    const attempts = [
      withUser(prisma, RACER, (tx) => openPacks(tx, RACER, packId, 1)),
      withUser(prisma, RACER, (tx) => openPacks(tx, RACER, packId, 1)),
    ].map((attempt) => attempt.then(asFulfilled, asRejected));

    // Released on the database's own report, with a ceiling so a build without
    // the lock — where nothing ever waits — still finishes and fails loudly.
    await waitForBlockedBackends(2, 5000);
    await barrier.query("COMMIT");
    await barrier.end();

    const [first, second] = await Promise.all(attempts);

    expect([first.status, second.status].sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);

    const refused = first.status === "rejected" ? first : second;
    expect(refused.error).toBeInstanceOf(EconomyError);
    expect((refused.error as EconomyError).code).toBe("INSUFFICIENT_FUNDS");

    // Never negative: the refused request bought nothing.
    expect(await balance(RACER)).toBe(0);

    const { rows } = await admin.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM "pack_opening" WHERE user_id = $1',
      [RACER]
    );
    expect(rows[0].count).toBe("1");
  });
});
