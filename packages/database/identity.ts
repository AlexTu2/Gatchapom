import type { PrismaClient } from "./generated/client";

/**
 * Adopting an identity inside a transaction, and checking that the policies are
 * actually in force while we do it.
 *
 * This lives apart from ./scoped.ts, which is `server-only` and reaches
 * Postgres over the Neon WebSocket protocol, so the tests cannot import it. The
 * tests need the real thing rather than a twin: a reimplemented copy of this
 * contract is a copy that can drift, and the first version of the test suite
 * did drift — it set the identity and never checked the role.
 */

/**
 * The client handed to code running inside a scoped transaction. Domain logic
 * imports this as a type only, so nothing it touches pulls in `server-only`.
 */
export type Transaction = Parameters<
  Parameters<PrismaClient["$transaction"]>[0]
>[0];

/**
 * Row-level security does not apply to a table's owner, to a superuser, or to a
 * role with BYPASSRLS. On Neon the role a project is created with is none of
 * ours and all three of those, and the repository has exactly one
 * `DATABASE_URL` — Prisma 7 reads the migration URL from prisma.config.ts and
 * has no `--url` flag, so the privileged URL has to be the one with that name.
 * Point the running application at it, which is the easiest mistake to make,
 * and every policy in the schema becomes decoration with no error anywhere.
 *
 * `row_security_active` is the check that catches all three cases at once: it
 * answers false for the owner and false for a BYPASSRLS role, where comparing
 * `current_user` to a name would be fooled by the second. Measured on this
 * schema: false as the migrate role, true as `gatchapom_app`, and false again
 * once that role is given BYPASSRLS.
 */
const RLS_WITNESS_TABLE = "public.ledger_entry";

export async function adoptIdentity(
  tx: Transaction,
  userId: string
): Promise<void> {
  if (!userId) {
    throw new Error(
      "A scoped transaction requires a user id; row-level security would deny every row."
    );
  }

  // One round trip for both. `set_config(..., true)` is transaction-local;
  // without that third argument a pooled connection would carry one user's
  // identity into the next request that got it.
  const [row] = await tx.$queryRaw<{ rls_active: boolean }[]>`
    SELECT set_config('app.user_id', ${userId}, true) AS identity,
           row_security_active(${RLS_WITNESS_TABLE}::regclass) AS rls_active
  `;

  if (!row?.rls_active) {
    throw new Error(
      "Row-level security is not in force for this connection, so the identity would not confine anything. The application is connected as a table owner, a superuser, or a role with BYPASSRLS — check which role DATABASE_URL names."
    );
  }
}

/**
 * Mirrors the account into our own `user` table the first time we see the id.
 *
 * Clerk owns the account; this row is the anchor every foreign key and every
 * policy hangs off, so nothing can be written for a user until it exists — and
 * two migrations have since changed the policy and the grant this depends on,
 * which is why it lives here, where a test as the application role can reach
 * it, rather than inside the `server-only` module.
 *
 * `role` is never written. The insert policy requires 'MEMBER' and the column
 * is not in the application's UPDATE grant at all, so this could not promote
 * anyone even if it tried to.
 */
/**
 * `user_display_name_length` caps this at 200 and the message trigger copies
 * it into `author_name`, which is capped at the same. Clerk promises nothing
 * about the length of a first name, and an over-long one would have turned
 * every message that user sent into a constraint violation.
 */
const DISPLAY_NAME_MAX = 200;

function bounded(name: string | null | undefined): string | null {
  if (name === null || name === undefined) {
    return null;
  }

  return name.slice(0, DISPLAY_NAME_MAX);
}

export function upsertUser(
  tx: Transaction,
  userId: string,
  profile: { displayName?: string | null; avatarUrl?: string | null } = {}
) {
  return tx.user.upsert({
    where: { id: userId },
    create: {
      id: userId,
      displayName: bounded(profile.displayName),
      avatarUrl: profile.avatarUrl ?? null,
    },
    // Only what was actually supplied, so a page that knows nothing about the
    // profile does not blank out what another one set.
    update: {
      ...(profile.displayName === undefined
        ? {}
        : { displayName: bounded(profile.displayName) }),
      ...(profile.avatarUrl === undefined
        ? {}
        : { avatarUrl: profile.avatarUrl }),
    },
    select: { id: true, role: true, displayName: true },
  });
}

/**
 * The balance, inside a transaction that already has an identity.
 *
 * There is no balance column: the balance *is* `sum(delta)` over the ledger,
 * which is why a wrong one cannot be written. It lives here rather than in
 * economy.ts or scoped.ts because both need it and a page that reads several
 * things at once should be able to get it without opening a second
 * transaction.
 */
export async function balanceWithin(
  tx: Transaction,
  userId: string
): Promise<number> {
  const [row] = await tx.$queryRaw<{ balance: bigint | null }[]>`
    SELECT sum(delta)::bigint AS balance
    FROM "ledger_entry"
    WHERE user_id = ${userId}
  `;

  return Number(row?.balance ?? 0);
}

/** `now()` as Postgres sees it — the clock that stamps and pays a session. */
export async function databaseNow(tx: Transaction): Promise<Date> {
  const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;

  if (!row) {
    throw new Error("Postgres did not answer SELECT now().");
  }

  return row.now;
}
