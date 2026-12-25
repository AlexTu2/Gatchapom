import "server-only";

import type { PrismaClient } from "./generated/client";
import { database } from "./index";

/**
 * Every domain table carries row-level security, and the policies read the
 * current identity from the `app.user_id` setting. A query that does not set it
 * sees nothing at all — absence of an identity is never a wildcard. So this is
 * the only sanctioned way for the application to touch user data.
 *
 * The identity is set with `set_config(..., true)`, which scopes it to the
 * transaction rather than the session. That third argument is load-bearing:
 * with a pooled connection a session-level setting would outlive the request
 * and serve one user's rows to whoever got the connection next.
 *
 * This is an interactive transaction so that the `set_config` and the queries
 * that follow are guaranteed the same connection.
 */

/**
 * The client handed to code running inside `withUser`. Exported so domain logic
 * can be written against it without importing this module at runtime — a
 * type-only import is erased, which keeps `server-only` out of tests.
 */
export type Transaction = Parameters<
  Parameters<PrismaClient["$transaction"]>[0]
>[0];

export function withUser<T>(
  userId: string,
  query: (tx: Transaction) => Promise<T>
): Promise<T> {
  if (!userId) {
    throw new Error("withUser requires a user id; RLS would deny every row.");
  }

  return database.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
    return query(tx);
  });
}

/**
 * Clerk owns the account; this mirrors it into our `user` table the first time
 * we see the id. The row is the anchor every foreign key and every policy
 * depends on, so nothing else can be written for a user until it exists.
 *
 * The insert is allowed by the `user_insert_self` policy precisely because the
 * id being written matches the identity that is writing it.
 */
export function ensureUser(
  userId: string,
  profile: { displayName?: string | null; avatarUrl?: string | null } = {}
) {
  return withUser(userId, (tx) =>
    tx.user.upsert({
      where: { id: userId },
      create: {
        id: userId,
        displayName: profile.displayName ?? null,
        avatarUrl: profile.avatarUrl ?? null,
      },
      // Only presentation fields, and never `role`: a trigger rejects any
      // attempt to change it, self-promotion included.
      update: {
        ...(profile.displayName === undefined
          ? {}
          : { displayName: profile.displayName }),
        ...(profile.avatarUrl === undefined
          ? {}
          : { avatarUrl: profile.avatarUrl }),
      },
    })
  );
}

/**
 * A balance is never stored. It is the sum of a user's ledger rows, which is
 * what makes "only server actions write, and every change is a row" checkable
 * rather than merely intended.
 */
export function balanceOf(userId: string): Promise<number> {
  return withUser(userId, async (tx) => {
    const [row] = await tx.$queryRaw<{ balance: bigint | null }[]>`
      SELECT sum(delta)::bigint AS balance
      FROM "ledger_entry"
      WHERE user_id = ${userId}
    `;

    return Number(row?.balance ?? 0);
  });
}
