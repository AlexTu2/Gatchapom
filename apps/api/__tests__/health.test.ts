/**
 * The health route answers one question: is row-level security in force for the
 * connection this deployment is using?
 *
 * The query behind it is proved against a real Postgres in
 * `packages/database/__tests__/identity.test.ts` — false as the migrate role,
 * true as `gatchapom_app`, false again once that role is given BYPASSRLS. What
 * is left to check here is only the mapping from each answer to a status code,
 * so the database is a stub. Reaching a real one from here would need Neon,
 * since `@repo/database` speaks that protocol and nothing else.
 */

import { beforeEach, expect, test, vi } from "vitest";

const queryRaw = vi.fn();

vi.mock("@repo/database", () => ({
  database: {
    get $queryRaw() {
      return queryRaw;
    },
  },
}));

const { GET } = await import("../app/health/route");

beforeEach(() => {
  queryRaw.mockReset();
});

test("says OK when the policies apply to this connection", async () => {
  queryRaw.mockResolvedValue([{ enforced: true }]);

  const response = await GET();

  expect(response.status).toBe(200);
  expect(await response.text()).toBe("OK");
});

test("refuses to say OK when they do not", async () => {
  // The misconfiguration no policy in the schema can defend against: the app
  // connected as a table owner, a superuser, or a BYPASSRLS role. Nothing else
  // in a running deployment reports it before someone signs in.
  queryRaw.mockResolvedValue([{ enforced: false }]);

  const response = await GET();

  expect(response.status).toBe(503);
  expect(await response.text()).toBe("ISOLATION NOT ENFORCED");
});

test("reports an unreachable database rather than throwing", async () => {
  queryRaw.mockRejectedValue(new Error("ECONNREFUSED"));

  const response = await GET();

  expect(response.status).toBe(503);
  expect(await response.text()).toBe("DATABASE UNREACHABLE");
});
