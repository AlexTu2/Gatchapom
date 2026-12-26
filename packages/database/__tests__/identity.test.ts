/**
 * The guard that catches the misconfiguration no policy can defend against:
 * the application connected as a role that row-level security does not apply
 * to.
 *
 * There is exactly one `DATABASE_URL` in this repository, because Prisma 7
 * reads the migration URL from prisma.config.ts and has no `--url` flag, so the
 * privileged URL has to be the one with that name. Point the running
 * application at it — the easiest mistake there is — and every policy becomes
 * decoration, silently: the owner is not subject to its own tables' policies,
 * and on Neon the role a project is created with is a member of
 * `neon_superuser`, which carries BYPASSRLS.
 *
 * Nothing in the schema can stop that, so the check lives in the one function
 * every scoped query goes through.
 */

import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "../generated/client";
import { adoptIdentity, upsertUser } from "../identity";
import {
  adminUrl,
  appClient,
  grantAppLogin,
  revokeAppLogin,
} from "./helpers/app-client";

const NOT_IN_FORCE_ERROR = /Row-level security is not in force/i;
const NEEDS_A_USER_ID_ERROR = /requires a user id/i;
const NOT_LOCAL_ERROR = /only run against a throwaway database/i;

let admin: Client;
let asApp: PrismaClient;
let asOwner: PrismaClient;

beforeAll(async () => {
  admin = new Client({ connectionString: adminUrl() });
  await admin.connect();

  asApp = appClient(await grantAppLogin(admin));

  // The same client the application builds, but pointed at the privileged role
  // — which is the whole scenario under test.
  asOwner = new PrismaClient({
    adapter: new PrismaPg({ connectionString: adminUrl() }),
  });
});

afterAll(async () => {
  await asApp?.$disconnect();
  await asOwner?.$disconnect();

  if (admin) {
    await revokeAppLogin(admin);
    await admin.end();
  }
});

describe("adopting an identity", () => {
  it("refuses to run as a role the policies do not apply to", async () => {
    await expect(
      asOwner.$transaction((tx) => adoptIdentity(tx, "user_anything"))
    ).rejects.toThrow(NOT_IN_FORCE_ERROR);
  });

  it("succeeds as the application role, and sets the identity", async () => {
    const identity = await asApp.$transaction(async (tx) => {
      await adoptIdentity(tx, "user_probe");

      const [row] = await tx.$queryRaw<{ user_id: string | null }[]>`
        SELECT app_current_user_id() AS user_id
      `;
      return row.user_id;
    });

    expect(identity).toBe("user_probe");
  });

  it("refuses an empty identity rather than letting the policies deny", async () => {
    // Failing here names the cause. Passing '' through would set the identity
    // to the empty string, which the shared-read policies would accept as a
    // signed-in user.
    await expect(
      asApp.$transaction((tx) => adoptIdentity(tx, ""))
    ).rejects.toThrow(NEEDS_A_USER_ID_ERROR);
  });
});

describe("mirroring the account into our own table", () => {
  const BORN = `user_born_${randomUUID()}`;

  afterAll(async () => {
    await admin?.query(`DELETE FROM "user" WHERE id = $1`, [BORN]);
  });

  it("creates the row on first sight, as a member", async () => {
    // The anchor every foreign key and every policy hangs off. Two migrations
    // have since changed the insert policy and the update grant this depends on
    // — user_insert_self now requires role = 'MEMBER', and UPDATE is granted on
    // named columns — and until now nothing exercised it as the application
    // role at all.
    const created = await asApp.$transaction(async (tx) => {
      await adoptIdentity(tx, BORN);
      return upsertUser(tx, BORN, { displayName: "Ada" });
    });

    expect(created).toEqual({ id: BORN, role: "MEMBER", displayName: "Ada" });
  });

  it("updates only what it is given on second sight", async () => {
    const updated = await asApp.$transaction(async (tx) => {
      await adoptIdentity(tx, BORN);
      // No displayName, so a page that knows nothing about the profile must not
      // blank out what another one set.
      return upsertUser(tx, BORN, { avatarUrl: "https://example.test/a.png" });
    });

    expect(updated.displayName).toBe("Ada");

    const { rows } = await admin.query<{ avatar_url: string }>(
      `SELECT avatar_url FROM "user" WHERE id = $1`,
      [BORN]
    );
    expect(rows[0].avatar_url).toBe("https://example.test/a.png");
  });
});

describe("the suite's own blast radius", () => {
  it("refuses to run against a database that is not on this machine", () => {
    const real = process.env.DATABASE_URL;

    try {
      process.env.DATABASE_URL =
        "postgresql://user:password@ep-example.eu-central-1.aws.neon.tech/gatchapom";
      expect(() => adminUrl()).toThrow(NOT_LOCAL_ERROR);
    } finally {
      process.env.DATABASE_URL = real;
    }
  });
});
