/**
 * Row-level-security isolation, checked as the application role against a
 * database built from empty by `prisma migrate deploy`.
 *
 * Why this does not use the exported `database` client: `packages/database/
 * index.ts` is `server-only` and talks to Neon over a WebSocket, so it cannot
 * reach an ordinary Postgres. More to the point, what is under test here is a
 * property of the database — which rows a role may see — not of Prisma's query
 * layer, so the test speaks SQL directly.
 *
 * Two connections, deliberately:
 *   - `admin`, the role that ran the migration. It owns the tables, so RLS does
 *     not apply to it; it is used only to seed and to read back the truth.
 *   - `app`, the unprivileged `gatchapom_app` role the application uses. Every
 *     isolation assertion runs here.
 *
 * The migration creates `gatchapom_app` with NOLOGIN and no password, so no
 * credential sits in migration history. This test grants it a login with a
 * password it generates itself, which is why CI needs no secret.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ADMIN_URL = process.env.DATABASE_URL;

if (!ADMIN_URL) {
  throw new Error(
    "DATABASE_URL must point at the migrated test database (the privileged role that ran the migration)."
  );
}

const APP_ROLE = "gatchapom_app";
const APP_PASSWORD = randomBytes(18).toString("hex");

// Hoisted so the matchers do not recompile a pattern on every assertion.
const ROW_LEVEL_SECURITY_ERROR = /row-level security/i;
const DENIED_OR_RLS_ERROR = /permission denied|row-level security/i;
const ROLE_NOT_SELF_ASSIGNABLE_ERROR = /role is not self-assignable/i;
const PERMISSION_DENIED_ERROR = /permission denied/i;
const PREFERENCE_RANGE_ERROR = /user_timer_preferences_range/i;
const CURRENT_PACK_FOREIGN_KEY_ERROR = /user_current_pack_id_fkey/i;
const THEME_FORMAT_ERROR = /pack_theme_format/i;

const USER_A = `user_a_${randomUUID()}`;
const USER_B = `user_b_${randomUUID()}`;
/** Promoted by the owner in beforeAll, so the admin policies have a positive case. */
const USER_ADMIN = `user_admin_${randomUUID()}`;
/** Never given a row, so the insert policy can be tested on an absent user. */
const USER_UNBORN = `user_unborn_${randomUUID()}`;
/**
 * Has a row and no sessions at all. The two "cannot start a session" tests
 * need a user with no running session, or `focus_session_one_running_per_user`
 * would refuse first and they would pass with the policy removed.
 */
const USER_FRESH = `user_fresh_${randomUUID()}`;

/** A completed session of A's with no reward row yet, for the one legal insert. */
let spareSession: string;
/** B's unpaid session, for the test that A cannot name it in a row of their own. */
let sessionOfB: string;
let stickerOfCatalogue: string;
/** A catalogue sticker nobody has drawn, for the forged-collection test. */
let stickerNeverDrawn: string;
/** A's running session, not yet due. */
let runningTooEarly: string;
/** B's running session, already past its deadline. */
let runningDue: string;
let packOfCatalogue: string;

let admin: Client;
let app: Client;

/** Runs a query as the app role with an identity set for that transaction only. */
async function asUser<T = unknown>(
  userId: string | null,
  sql: string,
  params: unknown[] = []
): Promise<{ rows: T[]; rowCount: number | null }> {
  await app.query("BEGIN");
  try {
    if (userId !== null) {
      await app.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    }
    const result = await app.query(sql, params);
    await app.query("COMMIT");
    return { rows: result.rows as T[], rowCount: result.rowCount };
  } catch (error) {
    await app.query("ROLLBACK");
    throw error;
  }
}

function appUrlFrom(adminUrl: string): string {
  const url = new URL(adminUrl);
  url.username = APP_ROLE;
  url.password = APP_PASSWORD;
  return url.toString();
}

beforeAll(async () => {
  admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();

  // Give the app role a login for the duration of the test run. The password
  // is generated here and never leaves the process.
  await admin.query(
    `ALTER ROLE "${APP_ROLE}" LOGIN PASSWORD '${APP_PASSWORD.replace(/'/g, "''")}'`
  );

  // Seed as the owner, which RLS does not restrict.
  await admin.query(
    `INSERT INTO "user" (id, role, updated_at)
     VALUES ($1, 'MEMBER', now()), ($2, 'MEMBER', now()), ($3, 'MEMBER', now()),
            ($4, 'MEMBER', now())`,
    [USER_A, USER_B, USER_ADMIN, USER_FRESH]
  );

  // The owner promotes. Until the hardening migration this was impossible —
  // the immutability trigger had no role test, so it blocked the owner too and
  // there was no supported way to make an admin at all.
  await admin.query(`UPDATE "user" SET role = 'ADMIN' WHERE id = $1`, [
    USER_ADMIN,
  ]);

  // Two focus sessions for A, one for B, each already completed so a ledger row
  // is allowed to reference it.
  const sessions: Record<string, string[]> = { [USER_A]: [], [USER_B]: [] };
  for (const [userId, count] of [
    [USER_A, 2],
    [USER_B, 1],
  ] as const) {
    for (let index = 0; index < count; index++) {
      const { rows } = await admin.query<{ id: string }>(
        `INSERT INTO "focus_session"
           (id, user_id, planned_minutes, started_at, earns_at, ended_at, state, completion_number)
         VALUES ($1, $2, 25, now(), now(), now(), 'COMPLETED', $3)
         RETURNING id`,
        [randomUUID(), userId, index + 1]
      );
      sessions[userId].push(rows[0].id);
    }
  }

  for (const [userId, ids] of Object.entries(sessions)) {
    for (const sessionId of ids) {
      await admin.query(
        `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
         VALUES ($1, 10, 'SESSION_REWARD', $2)`,
        [userId, sessionId]
      );
    }
  }

  // One unpaid session each. B's is the one A tries to name: with a reward row
  // already on it the global unique index would refuse first, and the point
  // here is the foreign key.
  const { rows: unpaidOfB } = await admin.query<{ id: string }>(
    `INSERT INTO "focus_session"
       (id, user_id, planned_minutes, started_at, earns_at, ended_at, state, completion_number)
     VALUES ($1, $2, 25, now(), now(), now(), 'COMPLETED', 2)
     RETURNING id`,
    [randomUUID(), USER_B]
  );
  sessionOfB = unpaidOfB[0].id;

  // One more of A's, left unpaid, so there is a cause row a legal insert can
  // name. Every other session already carries its reward.
  const { rows: spare } = await admin.query<{ id: string }>(
    `INSERT INTO "focus_session"
       (id, user_id, planned_minutes, started_at, earns_at, ended_at, state, completion_number)
     VALUES ($1, $2, 25, now(), now(), now(), 'COMPLETED', 3)
     RETURNING id`,
    [randomUUID(), USER_A]
  );
  spareSession = spare[0].id;

  // One running session each: A's is not due yet, B's is. A partial unique
  // index allows only one running session per user, which is why they are on
  // different users rather than both on A.
  const { rows: tooEarly } = await admin.query<{ id: string }>(
    `INSERT INTO "focus_session"
       (id, user_id, planned_minutes, started_at, earns_at, state)
     VALUES ($1, $2, 10, now(), now() + interval '10 minutes', 'RUNNING')
     RETURNING id`,
    [randomUUID(), USER_A]
  );
  runningTooEarly = tooEarly[0].id;

  const { rows: due } = await admin.query<{ id: string }>(
    `INSERT INTO "focus_session"
       (id, user_id, planned_minutes, started_at, earns_at, state)
     VALUES ($1, $2, 10, now() - interval '11 minutes', now() - interval '1 minute', 'RUNNING')
     RETURNING id`,
    [randomUUID(), USER_B]
  );
  runningDue = due[0].id;

  // A catalogue row, so a forged collection entry has something to point at.
  const packId = randomUUID();
  packOfCatalogue = packId;
  stickerOfCatalogue = randomUUID();
  stickerNeverDrawn = randomUUID();
  await admin.query(
    `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
     VALUES ($1, $2, 'Seed', 100, 1, now())`,
    [packId, `seed_${packId.slice(0, 8)}`]
  );
  await admin.query(
    `INSERT INTO "sticker" (id, pack_id, code, name, rarity, weight, image_key, updated_at)
     VALUES ($1, $2, $3, 'Seed sticker', 'COMMON', 1, 'stickers/seed.png', now())`,
    [stickerOfCatalogue, packId, `seed_${stickerOfCatalogue.slice(0, 8)}`]
  );
  await admin.query(
    `INSERT INTO "sticker" (id, pack_id, code, name, rarity, weight, image_key, updated_at)
     VALUES ($1, $2, $3, 'Never drawn', 'LEGENDARY', 1, 'stickers/never.png', now())`,
    [stickerNeverDrawn, packId, `seed_${stickerNeverDrawn.slice(0, 8)}`]
  );

  // One pack opening each, so the isolation assertion below covers openings
  // and drawn cards rather than only naming them.
  for (const userId of [USER_A, USER_B]) {
    const { rows: opening } = await admin.query<{ id: string }>(
      `INSERT INTO "pack_opening" (id, user_id, pack_id, paid_coins)
       VALUES ($1, $2, $3, 100) RETURNING id`,
      [randomUUID(), userId, packId]
    );
    await admin.query(
      `INSERT INTO "pack_opening_card" (id, opening_id, user_id, sticker_id, position)
       VALUES ($1, $2, $3, $4, 0)`,
      [randomUUID(), opening[0].id, userId, stickerOfCatalogue]
    );
  }

  app = new Client({ connectionString: appUrlFrom(ADMIN_URL) });
  await app.connect();
});

afterAll(async () => {
  await app?.end();
  if (admin) {
    await admin.query(`DELETE FROM "user" WHERE id = ANY($1)`, [
      [USER_A, USER_B, USER_ADMIN, USER_UNBORN, USER_FRESH],
    ]);
    await admin.query(`DELETE FROM "sticker" WHERE id = ANY($1)`, [
      [stickerOfCatalogue, stickerNeverDrawn],
    ]);
    await admin.query(
      `DELETE FROM "pack" WHERE id NOT IN (SELECT pack_id FROM "sticker")`
    );
    await admin.query(`ALTER ROLE "${APP_ROLE}" NOLOGIN PASSWORD NULL`);
    await admin.end();
  }
});

describe("the application role is actually subject to RLS", () => {
  // Without these, every assertion below could pass for the wrong reason: a
  // superuser, a BYPASSRLS role or a table owner skips policies entirely.
  it("is neither a superuser nor BYPASSRLS", async () => {
    const { rows } = await admin.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", [
      APP_ROLE,
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].rolsuper).toBe(false);
    expect(rows[0].rolbypassrls).toBe(false);
  });

  it("owns none of the tables it reads", async () => {
    const { rows } = await admin.query<{ relname: string }>(
      `SELECT relname FROM pg_class
       WHERE relkind = 'r'
         AND relnamespace = 'public'::regnamespace
         AND pg_get_userbyid(relowner) = $1`,
      [APP_ROLE]
    );

    expect(rows.map((row) => row.relname)).toEqual([]);
  });

  it("has row level security enabled on every domain table", async () => {
    const { rows } = await admin.query<{ relname: string }>(
      `SELECT relname FROM pg_class
       WHERE relkind = 'r'
         AND relnamespace = 'public'::regnamespace
         AND relname <> '_prisma_migrations'
         AND relrowsecurity = false`
    );

    expect(rows.map((row) => row.relname)).toEqual([]);
  });
});

describe("reads are confined to the current identity", () => {
  it("sees nothing at all when no identity is set", async () => {
    const { rows } = await asUser<{ count: string }>(
      null,
      `SELECT count(*)::text AS count FROM "ledger_entry"`
    );

    expect(rows[0].count).toBe("0");
  });

  it("sees its own rows", async () => {
    const { rows } = await asUser<{ count: string }>(
      USER_A,
      `SELECT count(*)::text AS count FROM "ledger_entry"`
    );

    expect(rows[0].count).toBe("2");
  });

  it("cannot see another user's rows, even asking for them by id", async () => {
    const { rows } = await asUser<{ count: string }>(
      USER_A,
      `SELECT count(*)::text AS count FROM "ledger_entry" WHERE user_id = $1`,
      [USER_B]
    );

    expect(rows[0].count).toBe("0");
  });

  it("cannot read another user's account row", async () => {
    const { rows } = await asUser<{ id: string }>(
      USER_A,
      `SELECT id FROM "user" WHERE id = $1`,
      [USER_B]
    );

    expect(rows).toEqual([]);
  });

  it("confines focus sessions, openings and drawn cards the same way", async () => {
    // B was seeded two completed sessions plus one running one, one opening
    // and one drawn card; A has more of each. Counting with no WHERE clause is
    // the point — the policy is what narrows the result.
    const { rows } = await asUser<{
      sessions: string;
      openings: string;
      cards: string;
    }>(
      USER_B,
      `SELECT (SELECT count(*)::text FROM "focus_session")     AS sessions,
              (SELECT count(*)::text FROM "pack_opening")      AS openings,
              (SELECT count(*)::text FROM "pack_opening_card") AS cards`
    );

    expect(rows[0]).toEqual({ sessions: "3", openings: "1", cards: "1" });
  });

  it("forgets the identity when the transaction ends", async () => {
    // set_config(..., true) is transaction-local. If it leaked, a pooled
    // connection would serve one user's rows to the next request.
    await asUser(USER_A, "SELECT 1");

    const result = await app.query(
      `SELECT count(*)::text AS count FROM "ledger_entry"`
    );

    expect(result.rows[0].count).toBe("0");
  });

  it("does not count a spent setting as an identity", async () => {
    // The sharp edge the test above cannot see. A custom setting that has been
    // set and released reads back as the empty string, not as NULL, and the
    // shared-read tables ask only whether the identity `IS NOT NULL`. So a
    // pooled connection that had finished with one request could read every
    // room, message and catalogue row with no identity at all. This probes a
    // shared table for that reason; ledger_entry compares with `=` and would
    // have passed either way.
    await asUser(USER_A, "SELECT 1");

    const raw = await app.query<{ setting: string | null }>(
      "SELECT current_setting('app.user_id', true) AS setting"
    );
    // Still '' rather than NULL — the fix is in the function, not the setting.
    expect(raw.rows[0].setting).toBe("");

    const identity = await app.query<{ is_null: boolean }>(
      "SELECT app_current_user_id() IS NULL AS is_null"
    );
    expect(identity.rows[0].is_null).toBe(true);

    const rooms = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "room"`
    );
    expect(rooms.rows[0].count).toBe("0");
  });
});

describe("writes cannot cross a user boundary", () => {
  it("refuses a row forged for another user", async () => {
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "ledger_entry" (user_id, delta, reason) VALUES ($1, 500, 'ADMIN_ADJUSTMENT')`,
        [USER_B]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot update another user's rows", async () => {
    // A granted column, so what is being tested is the policy and not the
    // grant. Note the shape of the refusal: an UPDATE whose USING clause
    // matches nothing is a silent zero-row result, not an error.
    const update = await asUser(
      USER_A,
      `UPDATE "focus_session" SET state = 'ABANDONED' WHERE user_id = $1`,
      [USER_B]
    );
    expect(update.rowCount).toBe(0);

    // Asserted as "none of them was abandoned" rather than "all of them are
    // completed", because B also has a running session now and the claim under
    // test is that A's statement touched nothing of B's.
    const { rows } = await admin.query<{ state: string }>(
      `SELECT state FROM "focus_session" WHERE user_id = $1`,
      [USER_B]
    );
    expect(rows.some((row) => row.state === "ABANDONED")).toBe(false);
  });

  it("cannot change a session's length or owner even on its own row", async () => {
    // Only state, ended_at and completion_number are granted. The rest decide
    // what a session earns, so they are fixed once the row exists.
    for (const column of [
      "planned_minutes = 60",
      "started_at = now()",
      "earns_at = now()",
      `user_id = '${USER_B}'`,
    ]) {
      await expect(
        asUser(
          USER_A,
          `UPDATE "focus_session" SET ${column} WHERE user_id = $1`,
          [USER_A]
        )
      ).rejects.toThrow(PERMISSION_DENIED_ERROR);
    }
  });

  it("cannot rewrite a ledger row through the session cascade", async () => {
    // The foreign key from ledger_entry to focus_session is ON UPDATE CASCADE,
    // and referential integrity checks bypass row-level security by design. So
    // while focus_session.id was updatable, renaming a session rewrote ledger
    // rows the role has no privilege to touch at all. Reproduced against the
    // init migration; the id is simply not a granted column now.
    await expect(
      asUser(USER_A, `UPDATE "focus_session" SET id = $1 WHERE user_id = $2`, [
        randomUUID(),
        USER_A,
      ])
    ).rejects.toThrow(PERMISSION_DENIED_ERROR);
  });

  it("cannot name another user's session as the cause of its own row", async () => {
    // Two things refuse this now and it is worth being exact about which. The
    // composite foreign key added by the hardening migration is the layer that
    // cannot be forgotten: without it the row was accepted, and because the
    // one-row-per-session unique index is global it permanently consumed the
    // slot the victim's own reward needed. Since 20261226030000 the insert
    // policy also requires the named session to belong to the row's own user,
    // so the policy is what answers first and the key never gets asked. The
    // assertion is the refusal; the key's continued existence is checked
    // separately below, because a policy is easier to drop than a constraint.
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
         VALUES ($1, 10, 'SESSION_REWARD', $2)`,
        [USER_A, sessionOfB]
      )
    ).rejects.toThrow(DENIED_OR_RLS_ERROR);

    const { rows: constraints } = await admin.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE conname = 'ledger_entry_session_user_fk'`
    );
    expect(constraints).toHaveLength(1);

    // And the victim's slot is still free, so the server can still pay them.
    const { rows } = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "ledger_entry"
       WHERE focus_session_id = $1 AND reason = 'SESSION_REWARD'`,
      [sessionOfB]
    );
    expect(rows[0].count).toBe("0");

    const paid = await asUser(
      USER_B,
      `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
       VALUES ($1, 10, 'SESSION_REWARD', $2)`,
      [USER_B, sessionOfB]
    );
    expect(paid.rowCount).toBe(1);
  });

  it("accepts a row for the current identity", async () => {
    const insert = await asUser(
      USER_A,
      `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
       VALUES ($1, 10, 'SESSION_REWARD', $2)`,
      [USER_A, spareSession]
    );

    expect(insert.rowCount).toBe(1);
  });
});

describe("the ledger is append-only for the application", () => {
  // Two locks hold this, and it is worth being precise about which one fires,
  // because the init migration's comments named the wrong one. Only SELECT and
  // INSERT are granted on ledger_entry, so an UPDATE or DELETE fails with
  // `permission denied for table ledger_entry` — the privilege system. Row-level
  // security alone would not do it: an UPDATE with no matching policy is a
  // silent zero-row result, not a refusal (which is why the "cannot update
  // another user's rows" test above asserts a rowCount of 0 and not a throw).
  // The matcher accepts either, so that adding a stray GRANT UPDATE here would
  // turn the error into a silent success and break these two tests.
  it("refuses to rewrite a ledger row it owns", async () => {
    await expect(
      asUser(
        USER_A,
        `UPDATE "ledger_entry" SET delta = 9999 WHERE user_id = $1`,
        [USER_A]
      )
    ).rejects.toThrow(DENIED_OR_RLS_ERROR);
  });

  it("refuses to delete a ledger row it owns", async () => {
    await expect(
      asUser(USER_A, `DELETE FROM "ledger_entry" WHERE user_id = $1`, [USER_A])
    ).rejects.toThrow(DENIED_OR_RLS_ERROR);
  });
});

describe("privilege cannot be self-granted", () => {
  it("refuses to promote itself to admin", async () => {
    // Two locks, and this asserts both. The outer one is the privilege: since
    // 20261225234500_preferences, UPDATE is granted on named columns and `role`
    // is not among them, so the statement does not reach the row.
    await expect(
      asUser(USER_A, `UPDATE "user" SET role = 'ADMIN' WHERE id = $1`, [USER_A])
    ).rejects.toThrow(PERMISSION_DENIED_ERROR);

    // The inner one is the trigger, which a future migration granting the
    // column would expose. Granting it here is how that future is tested now,
    // rather than discovering the trigger had quietly stopped working.
    await admin.query(`GRANT UPDATE (role) ON "user" TO "${APP_ROLE}"`);
    try {
      await expect(
        asUser(USER_A, `UPDATE "user" SET role = 'ADMIN' WHERE id = $1`, [
          USER_A,
        ])
      ).rejects.toThrow(ROLE_NOT_SELF_ASSIGNABLE_ERROR);
    } finally {
      await admin.query(`REVOKE UPDATE (role) ON "user" FROM "${APP_ROLE}"`);
    }
  });

  it("refuses a timer preference outside the allowed range", async () => {
    // The settings form offers 10-60 / 1-30 / 5-60 / 0-100, and the form is not
    // what holds them. These columns are presentation only: the length a
    // session really runs for is focus_session.planned_minutes, stamped by the
    // server. v1's equivalent setting decided the payout, which is how an
    // interval of 1 paid the bonus every session.
    for (const column of [
      "work_minutes = 5",
      "work_minutes = 61",
      "short_break_minutes = 0",
      "long_break_minutes = 999",
      "volume = 101",
    ]) {
      await expect(
        asUser(USER_A, `UPDATE "user" SET ${column} WHERE id = $1`, [USER_A])
      ).rejects.toThrow(PREFERENCE_RANGE_ERROR);
    }

    const inRange = await asUser(
      USER_A,
      `UPDATE "user" SET work_minutes = 50, short_break_minutes = 10,
              long_break_minutes = 30, volume = 80 WHERE id = $1`,
      [USER_A]
    );
    expect(inRange.rowCount).toBe(1);
  });

  it("lets a user wear a pack, and only on their own row", async () => {
    // user.current_pack_id picks whose theme the app wears. The UPDATE grant on
    // "user" is per column, so without its own GRANT this fails with
    // "permission denied" — which is what this test is here to notice.
    const packId = randomUUID();
    await admin.query(
      `INSERT INTO "pack" (id, code, name, price_coins, card_count, theme, updated_at)
       VALUES ($1, $2, 'Themed', 40, 1, '100devs', now())`,
      [packId, `themed_${packId.slice(0, 8)}`]
    );

    const mine = await asUser(
      USER_A,
      `UPDATE "user" SET current_pack_id = $2 WHERE id = $1`,
      [USER_A, packId]
    );
    expect(mine.rowCount).toBe(1);

    const theirs = await asUser(
      USER_A,
      `UPDATE "user" SET current_pack_id = $2 WHERE id = $1`,
      [USER_B, packId]
    );
    expect(theirs.rowCount).toBe(0);

    await expect(
      asUser(USER_A, `UPDATE "user" SET current_pack_id = $2 WHERE id = $1`, [
        USER_A,
        randomUUID(),
      ])
    ).rejects.toThrow(CURRENT_PACK_FOREIGN_KEY_ERROR);

    const cleared = await asUser(
      USER_A,
      `UPDATE "user" SET current_pack_id = NULL WHERE id = $1`,
      [USER_A]
    );
    expect(cleared.rowCount).toBe(1);

    // A theme key is a format, not a list: the app decides what it knows.
    await expect(
      admin.query(`UPDATE "pack" SET theme = 'Not A Key' WHERE id = $1`, [
        packId,
      ])
    ).rejects.toThrow(THEME_FORMAT_ERROR);
  });

  it("refuses to be born an admin", async () => {
    // The update path above was always closed. The insert path was not: the
    // trigger is BEFORE UPDATE, so it never saw an INSERT, and the insert
    // policy constrained only the id. A user whose row does not exist yet is a
    // reachable state, because not every page calls ensureUser. Reproduced
    // against the init migration: the row was created with role 'ADMIN' and the
    // same transaction then wrote a pack.
    await expect(
      asUser(
        USER_UNBORN,
        `INSERT INTO "user" (id, role, updated_at) VALUES ($1, 'ADMIN', now())`,
        [USER_UNBORN]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);

    // The same insert as a member is allowed, so what is refused is the role
    // and not the insert.
    const asMember = await asUser(
      USER_UNBORN,
      `INSERT INTO "user" (id, role, updated_at) VALUES ($1, 'MEMBER', now())`,
      [USER_UNBORN]
    );
    expect(asMember.rowCount).toBe(1);
  });

  it("cannot become an admin by shadowing the user table", async () => {
    // app_current_user_is_admin() was SECURITY DEFINER with no search_path and
    // a body parsed at execution time, which is the escalation the PostgreSQL
    // manual warns about by name: pg_temp is searched first and anyone may
    // write there. Reproduced against the init migration, where this returned
    // true. The function is SECURITY INVOKER now, its body is parsed at
    // definition time, and the reference is schema-qualified.
    await app.query("BEGIN");
    try {
      await app.query("SELECT set_config('app.user_id', $1, true)", [USER_A]);
      await app.query(`CREATE TEMP TABLE "user" (id text, role text)`);
      await app.query(`INSERT INTO pg_temp."user" VALUES ($1, 'ADMIN')`, [
        USER_A,
      ]);
      await app.query(`GRANT SELECT ON pg_temp."user" TO PUBLIC`);

      const { rows } = await app.query<{ is_admin: boolean }>(
        "SELECT app_current_user_is_admin() AS is_admin"
      );
      expect(rows[0].is_admin).toBe(false);
    } finally {
      await app.query("ROLLBACK");
    }
  });

  it("refuses to adjust a balance by hand", async () => {
    // ADMIN_ADJUSTMENT is the one reason that needs no cause row and whose only
    // constraint on delta is that it is nonzero. Until the hardening migration
    // no policy restricted it, so any member could mint any amount: two billion
    // coins in one statement, reproduced against the init migration.
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "ledger_entry" (user_id, delta, reason)
         VALUES ($1, 2000000000, 'ADMIN_ADJUSTMENT')`,
        [USER_A]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("lets an admin adjust a balance and write the catalogue", async () => {
    // The positive case the suite was missing entirely: every admin assertion
    // was a refusal, so app_current_user_is_admin() could have been hardwired
    // to false and nothing would have failed. Six policies depend on it.
    const adjustment = await asUser(
      USER_ADMIN,
      `INSERT INTO "ledger_entry" (user_id, delta, reason)
       VALUES ($1, 25, 'ADMIN_ADJUSTMENT')`,
      [USER_ADMIN]
    );
    expect(adjustment.rowCount).toBe(1);

    const packId = randomUUID();
    const pack = await asUser(
      USER_ADMIN,
      `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
       VALUES ($1, $2, 'Admin pack', 100, 1, now())`,
      [packId, `admin_${packId.slice(0, 8)}`]
    );
    expect(pack.rowCount).toBe(1);

    await admin.query(`DELETE FROM "pack" WHERE id = $1`, [packId]);
  });

  it("refuses a catalogue write from a non-admin", async () => {
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
         VALUES ($1, 'forged', 'Forged pack', 0, 1, now())`,
        [randomUUID()]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("still lets a member read the catalogue", async () => {
    const packId = randomUUID();
    await admin.query(
      `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
       VALUES ($1, $2, 'Starter', 100, 1, now())`,
      [packId, `starter_${packId.slice(0, 8)}`]
    );

    const { rows } = await asUser<{ id: string }>(
      USER_A,
      `SELECT id FROM "pack" WHERE id = $1`,
      [packId]
    );
    expect(rows).toHaveLength(1);

    await admin.query(`DELETE FROM "pack" WHERE id = $1`, [packId]);
  });
});

/**
 * What the database derives for itself, rather than believing.
 *
 * Every policy here used to ask who owns a row and none asked whether the row
 * is true, which an adversarial review turned into a four-billion-coin mint, a
 * session whose deadline had already passed, a bonus reachable by setting a
 * counter, and 99 of a LEGENDARY nobody had drawn. None of it was reachable
 * from a browser — no server action takes an amount, a timestamp, a counter or
 * a quantity — and all of it was reachable by anything holding the connection
 * string. Each test here goes red if its rule is dropped.
 */
describe("the economy is derived, not asserted", () => {
  it("cannot start a session that is already over", async () => {
    await expect(
      asUser(
        USER_FRESH,
        `INSERT INTO "focus_session" (id, user_id, planned_minutes, started_at, earns_at)
         VALUES ($1, $2, 60, now() - interval '2 hours', now() - interval '1 hour')`,
        [randomUUID(), USER_FRESH]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot start a session whose deadline disagrees with its length", async () => {
    await expect(
      asUser(
        USER_FRESH,
        `INSERT INTO "focus_session" (id, user_id, planned_minutes, started_at, earns_at)
         VALUES ($1, $2, 10, now(), now() + interval '60 minutes')`,
        [randomUUID(), USER_FRESH]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot finish a session before its time", async () => {
    await expect(
      asUser(
        USER_A,
        `UPDATE "focus_session"
            SET state = 'COMPLETED', ended_at = now(), completion_number = 4
          WHERE id = $1`,
        [runningTooEarly]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot be paid for a session that is still running", async () => {
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
         VALUES ($1, 4, 'SESSION_REWARD', $2)`,
        [USER_A, runningTooEarly]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot pay itself more than the session earned", async () => {
    // 25 minutes earns 10. Two billion is the number the review actually
    // inserted.
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
         VALUES ($1, 2000000000, 'SESSION_REWARD', $2)`,
        [USER_A, spareSession]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot pay a bonus on a session that is not a fourth", async () => {
    // spareSession is completion number 3.
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
         VALUES ($1, 50, 'STREAK_BONUS', $2)`,
        [USER_A, spareSession]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot write the counter the bonus is keyed off", async () => {
    await expect(
      asUser(USER_A, `UPDATE "user" SET completed_sessions = 3 WHERE id = $1`, [
        USER_A,
      ])
    ).rejects.toThrow(PERMISSION_DENIED_ERROR);
  });

  it("cannot put a sticker in its collection it has never drawn", async () => {
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "user_sticker" (user_id, sticker_id, count) VALUES ($1, $2, 99)`,
        [USER_A, stickerNeverDrawn]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);

    // And not more of one it has drawn than it drew.
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "user_sticker" (user_id, sticker_id, count) VALUES ($1, $2, 99)`,
        [USER_A, stickerOfCatalogue]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);

    // The one card it did draw, it may keep.
    const kept = await asUser(
      USER_A,
      `INSERT INTO "user_sticker" (user_id, sticker_id, count) VALUES ($1, $2, 1)`,
      [USER_A, stickerOfCatalogue]
    );
    expect(kept.rowCount).toBe(1);
  });

  it("cannot change which sticker a collection row is for", async () => {
    // The same hole as the session cascade, one table over: sticker_id is in
    // the key and message_sticker_is_owned_fk cascades on update, so this
    // rewrote `message`, which this role cannot update at all.
    await expect(
      asUser(
        USER_A,
        `UPDATE "user_sticker" SET sticker_id = $1 WHERE user_id = $2`,
        [stickerNeverDrawn, USER_A]
      )
    ).rejects.toThrow(PERMISSION_DENIED_ERROR);
  });

  it("cannot open a pack without paying what it costs", async () => {
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "pack_opening" (id, user_id, pack_id, paid_coins)
         VALUES ($1, $2, $3, 0)`,
        [randomUUID(), USER_A, packOfCatalogue]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);
  });

  it("cannot sign a message with somebody else's name", async () => {
    const { rows: room } = await admin.query<{ id: string }>(
      `INSERT INTO "room" (id, slug, name)
       VALUES ($1, $2, 'Seed room') RETURNING id`,
      [randomUUID(), `seed_${randomUUID().slice(0, 8)}`]
    );

    await expect(
      asUser(
        USER_A,
        `INSERT INTO "message" (id, room_id, user_id, body, author_name)
         VALUES ($1, $2, $3, 'hello', 'Victor (admin)')`,
        [randomUUID(), room[0].id, USER_A]
      )
    ).rejects.toThrow(PERMISSION_DENIED_ERROR);

    // What the trigger writes instead is the author's own name.
    await admin.query(`UPDATE "user" SET display_name = 'Ada' WHERE id = $1`, [
      USER_A,
    ]);
    const messageId = randomUUID();
    await asUser(
      USER_A,
      `INSERT INTO "message" (id, room_id, user_id, body)
       VALUES ($1, $2, $3, 'hello')`,
      [messageId, room[0].id, USER_A]
    );

    const { rows: written } = await admin.query<{ author_name: string }>(
      `SELECT author_name FROM "message" WHERE id = $1`,
      [messageId]
    );
    expect(written[0].author_name).toBe("Ada");
  });

  it("does not let even an admin write a room", async () => {
    // room_write_admin was FOR ALL beside a grant of SELECT and nothing else,
    // so no write ever reached it — a policy cannot grant a privilege the role
    // does not hold. The policy is gone; rooms are seeded by the migrate role
    // and nothing in the product creates one.
    await expect(
      asUser(
        USER_ADMIN,
        `INSERT INTO "room" (id, slug, name) VALUES ($1, $2, 'Lounge')`,
        [randomUUID(), `lounge_${randomUUID().slice(0, 8)}`]
      )
    ).rejects.toThrow(PERMISSION_DENIED_ERROR);

    const { rows } = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_policies
       WHERE tablename = 'room' AND policyname = 'room_write_admin'`
    );
    expect(rows[0].count).toBe("0");
  });

  it("completes a session only with the number it has actually earned", async () => {
    // B has two completed sessions, so the next one is the third. This runs
    // last because it is the one test here that changes state.
    await expect(
      asUser(
        USER_B,
        `UPDATE "focus_session"
            SET state = 'COMPLETED', ended_at = now(), completion_number = 99
          WHERE id = $1`,
        [runningDue]
      )
    ).rejects.toThrow(ROW_LEVEL_SECURITY_ERROR);

    const finished = await asUser(
      USER_B,
      `UPDATE "focus_session"
          SET state = 'COMPLETED', ended_at = now(), completion_number = 3
        WHERE id = $1`,
      [runningDue]
    );
    expect(finished.rowCount).toBe(1);

    // And the cached counter followed, without the application writing it.
    const { rows } = await admin.query<{ completed_sessions: number }>(
      `SELECT completed_sessions FROM "user" WHERE id = $1`,
      [USER_B]
    );
    expect(rows[0].completed_sessions).toBe(3);
  });
});
