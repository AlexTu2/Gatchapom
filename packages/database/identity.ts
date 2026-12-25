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
