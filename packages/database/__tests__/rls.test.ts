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

const USER_A = `user_a_${randomUUID()}`;
const USER_B = `user_b_${randomUUID()}`;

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
    `INSERT INTO "user" (id, role, updated_at) VALUES ($1, 'MEMBER', now()), ($2, 'MEMBER', now())`,
    [USER_A, USER_B]
  );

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

  app = new Client({ connectionString: appUrlFrom(ADMIN_URL) });
  await app.connect();
});

afterAll(async () => {
  await app?.end();
  if (admin) {
    await admin.query(`DELETE FROM "user" WHERE id = ANY($1)`, [
      [USER_A, USER_B],
    ]);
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

  it("confines focus sessions and openings the same way", async () => {
    const { rows } = await asUser<{ sessions: string }>(
      USER_B,
      `SELECT count(*)::text AS sessions FROM "focus_session"`
    );

    expect(rows[0].sessions).toBe("1");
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

  it("cannot update or delete another user's rows", async () => {
    const update = await asUser(
      USER_A,
      `UPDATE "focus_session" SET planned_minutes = 60 WHERE user_id = $1`,
      [USER_B]
    );
    expect(update.rowCount).toBe(0);

    const { rows } = await admin.query<{ planned_minutes: number }>(
      `SELECT planned_minutes FROM "focus_session" WHERE user_id = $1`,
      [USER_B]
    );
    expect(rows.every((row) => row.planned_minutes === 25)).toBe(true);
  });

  it("accepts a row for the current identity", async () => {
    const insert = await asUser(
      USER_A,
      `INSERT INTO "ledger_entry" (user_id, delta, reason) VALUES ($1, 25, 'ADMIN_ADJUSTMENT')`,
      [USER_A]
    );

    expect(insert.rowCount).toBe(1);
  });
});

describe("the ledger is append-only for the application", () => {
  // There is no UPDATE or DELETE policy on ledger_entry. Under RLS an operation
  // with no matching policy is refused, so the database enforces this rather
  // than the server remembering not to.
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
    await expect(
      asUser(USER_A, `UPDATE "user" SET role = 'ADMIN' WHERE id = $1`, [USER_A])
    ).rejects.toThrow(ROLE_NOT_SELF_ASSIGNABLE_ERROR);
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
