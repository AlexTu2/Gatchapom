// Prisma 7 does not read .env by itself; without this the CLI sees only what
// the shell exported. `dotenv/config` does not overwrite a variable already in
// the environment, so passing DATABASE_URL inline still wins over the file —
// which is how the throwaway local Postgres is addressed.
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // Migrations need a *direct* connection. Neon's pooled endpoint is
    // PgBouncer in transaction mode, which does not keep session state, and it
    // fails in ways that never mention pooling: `prepared statement "s0"
    // already exists`, a `SET search_path` that evaporates after its own
    // statement, or a write landing on a backend another client left read-only
    // (SQLSTATE 25006). None of that is theoretical for this schema, which
    // creates roles, policies and SECURITY DEFINER functions.
    //
    // `neon env pull` writes the direct string as DATABASE_URL_UNPOOLED and
    // the pooled one as DATABASE_URL. A plain Postgres has no UNPOOLED
    // variable, so the fallback is what local runs use.
    url: process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "",
  },
});
