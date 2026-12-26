/**
 * A Prisma client that reaches an ordinary Postgres as the unprivileged
 * application role.
 *
 * The exported client in ../../index.ts cannot be used here: it is
 * `server-only` and speaks the Neon serverless protocol over a WebSocket, so it
 * cannot connect to a plain container. This builds an equivalent over
 * `@prisma/adapter-pg` against the same generated client, which means the
 * domain code under test runs through the real query layer with real policies
 * in force — not a mock of either.
 */

import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import type { Client } from "pg";
import { PrismaClient } from "../../generated/client";
import { adoptIdentity, type Transaction } from "../../identity";

const APP_ROLE = "gatchapom_app";

/**
 * Only a database on this machine. The suite rebuilds schema objects and ends
 * by taking the application role's login away — `ALTER ROLE ... NOLOGIN
 * PASSWORD NULL` — which against a staging or production URL locks the
 * application out, and on Neon a role with a NULL password cannot have one
 * reset from the console, CLI or API. A typo in DATABASE_URL should fail here
 * rather than there.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function adminUrl(): string {
  const url = process.env.DATABASE_URL;

  if (!url) {
    throw new Error(
      "DATABASE_URL must point at the migrated test database (the role that ran the migration)."
    );
  }

  const { hostname } = new URL(url);

  if (!LOCAL_HOSTS.has(hostname)) {
    throw new Error(
      `These tests only run against a throwaway database on this machine, and DATABASE_URL names ${hostname}. They end by revoking the application role's login, which would lock a real deployment out.`
    );
  }

  return url;
}

/**
 * The migration creates the application role with no password on purpose, so
 * nothing secret lives in migration history. Tests mint one per run and hand it
 * back, which is also why CI needs no secret.
 */
export async function grantAppLogin(admin: Client): Promise<string> {
  const password = randomBytes(18).toString("hex");

  await admin.query(
    `ALTER ROLE "${APP_ROLE}" LOGIN PASSWORD '${password.replace(/'/g, "''")}'`
  );

  return password;
}

export async function revokeAppLogin(admin: Client): Promise<void> {
  await admin.query(`ALTER ROLE "${APP_ROLE}" NOLOGIN PASSWORD NULL`);
}

export function appUrl(password: string): string {
  const url = new URL(adminUrl());
  url.username = APP_ROLE;
  url.password = password;
  return url.toString();
}

export function appClient(password: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: appUrl(password) }),
  });
}

/**
 * `withUser` with the client passed in rather than taken from the `server-only`
 * module. The identity itself is adopted by the same `adoptIdentity` the
 * application calls, not a copy of it — the earlier copy set the identity and
 * omitted the check that row-level security is in force, which is exactly the
 * drift a twin invites.
 */
export function withUser<T>(
  prisma: PrismaClient,
  userId: string,
  query: (tx: Transaction) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await adoptIdentity(tx, userId);
    return query(tx);
  });
}
