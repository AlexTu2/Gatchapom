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
const FOREIGN_KEY_ERROR = /violates foreign key constraint/i;
const PREFERENCE_RANGE_ERROR = /user_timer_preferences_range/i;

const USER_A = `user_a_${randomUUID()}`;
const USER_B = `user_b_${randomUUID()}`;
/** Promoted by the owner in beforeAll, so the admin policies have a positive case. */
const USER_ADMIN = `user_admin_${randomUUID()}`;
/** Never given a row, so the insert policy can be tested on an absent user. */
const USER_UNBORN = `user_unborn_${randomUUID()}`;

/** A completed session of A's with no reward row yet, for the one legal insert. */
let spareSession: string;
/** B's unpaid session, for the test that A cannot name it in a row of their own. */
let sessionOfB: string;
let stickerOfCatalogue: string;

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
     VALUES ($1, 'MEMBER', now()), ($2, 'MEMBER', now()), ($3, 'MEMBER', now())`,
    [USER_A, USER_B, USER_ADMIN]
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

  // A catalogue row, so a forged collection entry has something to point at.
  const packId = randomUUID();
  stickerOfCatalogue = randomUUID();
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
      [USER_A, USER_B, USER_ADMIN, USER_UNBORN],
    ]);
    await admin.query(`DELETE FROM "sticker" WHERE id = $1`, [
      stickerOfCatalogue,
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
    // B was seeded two sessions, one opening and one drawn card; A has more of
    // each. Counting with no WHERE clause is the point — the policy is what
    // narrows the result.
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

    expect(rows[0]).toEqual({ sessions: "2", openings: "1", cards: "1" });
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

    const { rows } = await admin.query<{ state: string }>(
      `SELECT state FROM "focus_session" WHERE user_id = $1`,
      [USER_B]
    );
    expect(rows.every((row) => row.state === "COMPLETED")).toBe(true);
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
    // The insert policy checks the row's own user_id, which is the attacker's,
    // so it passes. What stops this is the composite foreign key added by the
    // hardening migration. Without it the row was accepted, and because the
    // one-row-per-session unique index is global it permanently consumed the
    // slot the victim's own reward needed.
    await expect(
      asUser(
        USER_A,
        `INSERT INTO "ledger_entry" (user_id, delta, reason, focus_session_id)
         VALUES ($1, 1, 'SESSION_REWARD', $2)`,
        [USER_A, sessionOfB]
      )
    ).rejects.toThrow(FOREIGN_KEY_ERROR);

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
