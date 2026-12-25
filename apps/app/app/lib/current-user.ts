import { auth, currentUser } from "@repo/auth/server";
import { ensureUser, withUser } from "@repo/database/scoped";
import { cache } from "react";

/**
 * The identity, and the row that identity needs to exist.
 *
 * Only the dashboard used to call `ensureUser`, which was a bug waiting for its
 * first user: signing in returns people to the page they asked for, so anyone
 * whose first click was a link to /focus, /settings or a room arrived with no
 * row at all. Those pages read with `findUniqueOrThrow`, and the actions would
 * have hit a foreign key. Every page goes through here now.
 *
 * `cache` is React's per-request memo, so a page that calls this three times
 * upserts once. It does not cache across requests, which is right — the name
 * and picture come from Clerk and should follow a change there on the next load.
 */
export const requireUser = cache(async (): Promise<string | null> => {
  const { userId } = await auth();

  if (!userId) {
    return null;
  }

  const user = await currentUser();

  await ensureUser(userId, {
    displayName: user?.firstName ?? null,
    avatarUrl: user?.imageUrl ?? null,
  });

  return userId;
});

/**
 * Whether the signed-in user is an admin, for deciding what to *show*.
 *
 * Not a security boundary and not treated as one: the admin-only writes are
 * refused by the `pack` and `sticker` policies whatever this returns. It exists
 * so a member is not shown a link that would 404 and a button that would fail.
 */
export const isAdmin = cache(async (): Promise<boolean> => {
  const userId = await requireUser();

  if (!userId) {
    return false;
  }

  const me = await withUser(userId, (tx) =>
    tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { role: true },
    })
  );

  return me.role === "ADMIN";
});
