import { database } from "@repo/database";

/**
 * What this answers is not "is the process up" — the response would be 200
 * either way — but "is the one thing no policy can defend against true right
 * now": that the running application is connected as a role row-level security
 * actually applies to.
 *
 * There is one `DATABASE_URL`, because Prisma 7 reads the migration URL from
 * prisma.config.ts and has no `--url` flag, so the privileged URL has to be the
 * one with that name. Point production at it and every policy in the schema
 * becomes decoration, with no error anywhere and nothing in a log. `withUser`
 * throws on this for a signed-in request; this is how a deployment can be asked
 * before anyone signs in.
 *
 * `row_security_active` is false for a table's owner, false for a superuser and
 * false for a role with BYPASSRLS, which is all three of the ways this goes
 * wrong. Comparing `current_user` to a name would miss the third.
 *
 * Deliberately says nothing about which role it is, or anything else about the
 * deployment: a caller learns whether the answer is yes.
 */
export const GET = async (): Promise<Response> => {
  try {
    const [row] = await database.$queryRaw<{ enforced: boolean }[]>`
      SELECT row_security_active('public.ledger_entry'::regclass) AS enforced
    `;

    if (!row?.enforced) {
      return new Response("ISOLATION NOT ENFORCED", { status: 503 });
    }

    return new Response("OK", { status: 200 });
  } catch {
    return new Response("DATABASE UNREACHABLE", { status: 503 });
  }
};
