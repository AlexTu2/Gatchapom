# Gatchapom v2

A focus timer that pays out a currency you spend on sticker packs. v2 moves the
wallet, the pack rolls and the session clock to the server, so the browser can no
longer mint currency or decide a roll.

## v1

v1 was a 2025 hackathon build: a Vite + React app that wrote balances straight
into Appwrite account preferences from the browser. It is preserved, not deleted:

- Code: tag [`v1-hackathon`](../../tree/v1-hackathon) (commit `6642ae5`). Read a
  v1 file with `git show v1-hackathon:src/Store.tsx`.
- Data: `scripts/export-appwrite.mjs` exported the live Appwrite project
  (users with prefs and password hashes, every file, every document, the
  function's source) to `export/`, with a sha256 manifest. That directory is
  **git-ignored on purpose** — it holds 50 users' emails and argon2 password
  hashes. Keep it out of every commit.

## Stack

next-forge (Turborepo) trimmed to what v2 needs:

| Path | What it is | Port |
|------|------------|------|
| `apps/app` | The authenticated app | 3000 |
| `apps/api` | Webhooks and cron | 3002 |
| `apps/studio` | Prisma Studio | 3005 |

`web`, `docs`, `email` and `storybook`, plus the `cms` and `internationalization`
packages, were removed with the marketing site; add them back when they earn it.

## Develop

```bash
bun install
bun run dev          # all apps
bun dev --filter app # just the app
```

`packages/database/.env` needs a `DATABASE_URL` before `bun run migrate` will do
anything. Every other integration key is optional — a missing key disables its
feature instead of breaking the build. Copy `apps/app/.env.example` when you have
real values; do not commit a file of empty placeholders, since an empty string
fails env validation where an absent key passes.

## The data layer

A balance is never stored. It is `sum(delta)` over a user's `ledger_entry`
rows, so "only server actions write, and every change is a ledger row" is a
property of the schema rather than a habit. The ledger has no `UPDATE` or
`DELETE` policy at all, and under row-level security an operation with no
matching policy is refused — the database makes it append-only.

Every domain table carries RLS. The policies read the current identity from
`app.user_id`, which `withUser()` in `packages/database/scoped.ts` sets per
transaction with `set_config(..., true)`. Transaction-local is the point: a
session-level setting would outlive the request and serve one user's rows to
whoever got the pooled connection next. **A query that skips `withUser` sees
nothing**, because an unset identity compares as NULL and denies.

The application connects as `gatchapom_app`, which owns no tables and has
neither superuser nor `BYPASSRLS` — all three would skip policies. The
migration creates it with no password, so no credential sits in migration
history; whoever deploys runs `ALTER ROLE "gatchapom_app" LOGIN PASSWORD '...'`
separately, which is why the migrate URL and the runtime URL are different
users.

### Running it locally

A throwaway Postgres, on 5435 because 5432 and 5433 are taken on the usual dev
machine:

```bash
docker run -d --rm --name gatchapom-test-pg \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=gatchapom \
  -p 127.0.0.1:5435:5432 postgres:18-alpine

export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5435/gatchapom"
bun run migrate:deploy   # builds the schema from empty
bun run test:db          # proves isolation as gatchapom_app

docker rm -f gatchapom-test-pg
```

Use `127.0.0.1`, not `localhost`: Prisma resolves the latter to IPv6 and fails
with P1001 against a Docker Desktop port mapping.

## Checks

```bash
bun run check   # biome / ultracite
bun run build   # turbo build; its test task runs first
bun run test:db # row-level security, needs a migrated Postgres
```

CI runs `check` and `build` in one job, and the isolation test in a separate one
against a Postgres service container built from empty. Neither needs a secret.

`test:db` is deliberately not called `test`: turbo declares `build` as
`dependsOn: ["^build", "test"]`, so anything reachable from `test` would run
during every build, including Vercel's, where there is no database.

## Rules v2 keeps

- Only server actions write the wallet, and every change is a ledger row.
- The server draws packs with `crypto.randomInt` and records each opening.
- The server stamps session start and finish. No dev switch ships.
- The server counts completions and pays the bonus on every fourth.
- Uploading stickers is an admin route.

## Art and sound

v1's sticker art, sound clips and currency name came from community
contributors. Until each of them licenses their work in writing, v2 ships
original art, a neutral currency name and no sound.
