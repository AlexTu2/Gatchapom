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
import type { Transaction } from "../../scoped";

const APP_ROLE = "gatchapom_app";

export function adminUrl(): string {
  const url = process.env.DATABASE_URL;

  if (!url) {
    throw new Error(
      "DATABASE_URL must point at the migrated test database (the role that ran the migration)."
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
 * The test-side twin of `withUser`. Same contract: an interactive transaction
 * with the identity set transaction-locally, so the policies see it and it
 * cannot leak onto the next user of the connection.
 */
export function withUser<T>(
  prisma: PrismaClient,
  userId: string,
  query: (tx: Transaction) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
    return query(tx);
  });
}
