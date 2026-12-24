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

## Checks

```bash
bun run check   # biome / ultracite
bun run build   # turbo build; its test task runs first
```

CI runs both on every push and pull request, with placeholder env values and no
secrets.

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
