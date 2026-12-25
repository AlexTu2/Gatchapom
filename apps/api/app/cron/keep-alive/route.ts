import { database } from "@repo/database";

/**
 * Keeps a serverless Postgres from idling into a suspended state.
 *
 * next-forge shipped this as a create-then-delete round trip against its stub
 * `Page` model. That model is gone, and writing a throwaway row to prove the
 * database answers was never the point — a read does it without touching
 * anything. Nothing here may write: every table carries row-level security and
 * this runs on a schedule with no user identity, so a write would be refused
 * anyway, correctly.
 */
export const GET = async () => {
  await database.$queryRaw`SELECT 1`;

  return new Response("OK", { status: 200 });
};
