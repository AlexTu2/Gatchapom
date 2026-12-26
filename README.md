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
property of the schema rather than a habit. The ledger is append-only for the
application because only `SELECT` and `INSERT` are granted on it: an `UPDATE`
fails with `permission denied for table ledger_entry`. It is worth naming the
right lock, because an earlier version of this file named the wrong one — row
level security alone would *not* do this. An `UPDATE` with no matching policy is
a silent zero-row result, not a refusal; the privilege system is what refuses.
`TRUNCATE` is not subject to row level security at all, so a future blanket
`GRANT` would undo it.

Every domain table carries RLS. The policies read the current identity from
`app.user_id`, which `withUser()` in `packages/database/scoped.ts` sets per
transaction with `set_config(..., true)`. Transaction-local is the point: a
session-level setting would outlive the request and serve one user's rows to
whoever got the pooled connection next. **A query that skips `withUser` sees
nothing**, because an unset identity reads as NULL and every comparison denies.

The application connects as `gatchapom_app`, which owns no tables and has
neither superuser nor `BYPASSRLS` — all three would skip policies. The
migration creates it with no password, so no credential sits in migration
history; whoever deploys runs `ALTER ROLE "gatchapom_app" LOGIN PASSWORD '...'`
separately.

There is only one `DATABASE_URL`, because Prisma 7 reads the migration URL from
`prisma.config.ts` and has no `--url` flag, so the privileged URL has to be the
one with that name. Pointing the running application at it is therefore the
easiest mistake to make, and it makes every policy here decoration with no error
anywhere. Nothing in the schema can prevent that, so `withUser` checks
`row_security_active` on each transaction and throws if the answer is false —
which catches the owner, a superuser and a `BYPASSRLS` role alike, where
comparing `current_user` to a name would miss the third.

### Why there is no FORCE ROW LEVEL SECURITY

A table's owner is exempt from its own policies, and the usual answer is
`ALTER TABLE ... FORCE ROW LEVEL SECURITY`. It is not used here, because on
Neon it would be decoration. Neon grants `BYPASSRLS` to the role it creates
with the project — `gatchapom_owner` has `rolbypassrls = true` — and
`BYPASSRLS` beats `FORCE`: the attribute skips the row security system
outright rather than making the owner subject to it. Measured, not assumed,
on 2026-12-25: `FORCE` on `ledger_entry` left `row_security_active` false and
the owner still saw every row, and `ALTER ROLE "gatchapom_owner" NOBYPASSRLS`
is refused with `permission denied to alter role`, so the attribute cannot be
dropped from inside the database either.

`FORCE` does work where the owner is a plain role. The same experiment against
a throwaway local database, with an owner created `NOSUPERUSER NOBYPASSRLS`,
went from two rows visible to none the moment the table was forced. So adding
it would buy nothing on Neon and would, on a deployment where it did bite,
break `bun run seed` — the catalogue is admin-write, and an owner with no
`app.user_id` is not an admin. That trade is not worth taking for a
configuration this project does not have.

What protects the application is therefore not the owner's own privileges but
the rule that the application never holds them: `gatchapom_app` has no
`BYPASSRLS`, and `withUser` throws if `row_security_active` is false, which is
precisely the case where someone has pointed the app at the owner URL. The
owner credential exists for migrations, the seed and hand-written SQL, and
anyone holding it can read everything — that is what it is for, and no policy
in this schema is meant to stop it.

If that ever needs to change, the move is to transfer table ownership to a
role created in SQL rather than through Neon's API, since a SQL-created role
does not get `BYPASSRLS` — `gatchapom_app` is the proof — and then force the
tables and give the seed an identity. That is deployment surgery, not a
migration.

### Chat

Reads in a room are shared — everyone sees everyone's messages, which is the
one read policy in this schema that is not own-rows-only, and Phase 4's gate
needs it. Writes are still the author's own.

A sticker attached to a message has to be one the sender owns, and that is a
composite foreign key from `message (user_id, sticker_id)` onto `user_sticker`,
not a check inside a server action. A foreign key containing a NULL is
satisfied by default, which is what keeps a text-only message legal. v1 would
have accepted any sticker id the browser named.

There is no push channel. next-forge ships Liveblocks and its key is optional,
so a deployment without one has nothing to push over; an open room polls every
four seconds instead. That is enough for two browsers to see each other, and it
is not realtime.

What it polls is a server action that reads `message` and nothing else. It used
to be `router.refresh()`, which re-ran the whole route on every tick of every
open tab: an Arcjet decision, Clerk's `currentUser()`, the admin check, the
layout's `user.upsert` — a write — and then both of the page's own queries.
Four transactions and an auth round trip, about nine hundred times an hour per
tab, to learn whether anybody had said anything.

Clock times in the UI are rendered by `LocalTime`, which draws UTC on the
server and swaps to the reader's own zone once mounted. Server components
formatted these with `toLocaleTimeString("en-GB")`, which takes the *server's*
zone — UTC on Vercel — so every reader was shown UTC and told it was local.

### What the database enforces, and what it does not

Worth being exact about, because the two are easy to conflate:

The **database** enforces who may see and write a row, that a user cannot
promote themselves or be created as an admin, that the ledger is append-only,
that a ledger row may only name a cause belonging to the same user, that one
session runs at a time, and that a session pays its reward and its bonus at
most once each.

Since `20261226030000_derive_the_economy` it also enforces the parts of the
economy it can derive for itself. A session's `earns_at` must equal its
`started_at` plus its length and its `started_at` must be now, so a deadline
cannot be inserted in the past. A session may only be completed once its
deadline has passed, with an `ended_at` of now, and with a completion number
equal to one more than the sessions already completed — a number Postgres
counts rather than one the caller supplies. An earning must name a *completed*
session of the same user, and its amount must be the amount that session
earns; a bonus must be fifty and must fall on a fourth. A pack opening must
pay the pack's real price, a drawn card must be of a sticker in that pack, and
a collection entry may not exceed the cards actually drawn. The name on a
message is written by a trigger from the author's own row, not by whoever
inserts it.

**What it still does not enforce is the draw.** The cards come from
`crypto.randomInt` in Node, so the server decides which sticker a pack yields
and no policy can check that decision — closing it would mean moving the draw
into Postgres, which contradicts where the plan says it lives. What is bounded
is the cost: getting a LEGENDARY now requires opening a pack that contains it
and paying what that pack charges.

None of this was ever reachable from a browser. No server action accepts an
amount, a finish time, a completion counter, an author name or a quantity, and
`economy.ts` is still the only module that decides the amounts. The difference
is what happens if the application's connection string leaks or the server is
compromised: before, that was an unlimited mint and a forged session clock,
measured; now it is an attacker who can choose which card came out of a pack
they paid full price for.

### Running it locally

A throwaway Postgres, on 5435 because 5432 and 5433 are taken on the usual dev
machine:

```bash
docker run -d --rm --name gatchapom-test-pg \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=gatchapom \
  -p 127.0.0.1:5435:5432 postgres:18-alpine

export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5435/gatchapom"
bun run migrate:deploy   # builds the schema from empty
bun run seed             # the starter pack; admin-write, so not the app's job
bun run test:db          # proves isolation and the economy as gatchapom_app

docker rm -f gatchapom-test-pg
```

Use `127.0.0.1`, not `localhost`: Prisma resolves the latter to IPv6 and fails
with P1001 against a Docker Desktop port mapping.

## Checks

```bash
bun run check   # biome / ultracite
bun run build   # turbo build; its test task runs first
bun run test:db # isolation and economy, needs a migrated Postgres on this machine
```

CI runs `check` and `build` in one job, and the isolation test in a separate one
against a Postgres service container built from empty. Neither needs a secret.

`test:db` is deliberately not called `test`: turbo declares `build` as
`dependsOn: ["^build", "test"]`, so anything reachable from `test` would run
during every build, including Vercel's, where there is no database.

`test` declares `dependsOn: ["^test", "^build"]`, and the `^build` half is
load-bearing. Without it turbo is free to run `api#test` before
`@repo/database#build`, and `prisma generate` is what writes
`./generated/client`. The same commit passed on a push run and failed on a
pull_request run with `Failed to resolve import "./generated/client"` — it was
ordering luck, not a code difference. There is no cycle: a package's `test`
waits on its *dependencies’* build, never its own.

### The browser gates

`e2e/` holds a Playwright spec for each of the two plan gates that needs a real
browser — Phase 3's "earn, then open a pack" and Phase 4's two-browser sticker
test. All three pass, most recently against the deployed beta at
`https://gatchapom.vercel.app`: 3 passed in 11.2 minutes, of which 10.5 is the
focus spec waiting out a real session.

Nothing in CI runs them. They need a running deployment and two real Clerk
accounts, so they stay a manual gate; `e2e/README.md` says what they need, how
long they take and why, and which half of the Phase 4 gate a browser can only
partly make.

## Rules v2 keeps

- Only server actions write the wallet, and every change is a ledger row.
- The server draws packs with `crypto.randomInt` and records each opening.
- The server stamps session start and finish. No dev switch ships.
- The server counts completions and pays the bonus on every fourth.
- Writing the catalogue is an admin route: `/admin/catalogue`, which 404s for
  anyone else. It accepts no image bytes. `imageKey` is a key into object
  storage and no object storage is wired up, so a sticker created there has a
  row and no picture. The admin check on the page and the hidden sidebar link
  are courtesies; what actually refuses a member is the `pack` and `sticker`
  insert policies, which an `rls` test exercises from both sides.

To make yourself an admin, do it in the database — there is no route for it, by
design, and the `user_role_is_immutable` trigger blocks the app role from
changing any role at all:

```sql
UPDATE "user" SET role = 'ADMIN' WHERE id = '<clerk user id>';
```

## Deploying

In order, because two of these steps are easy to get wrong in a way that shows
no error.

1. **A Postgres.** Neon or anything else. Create the database, then
   `DATABASE_URL=... bun run migrate:deploy` and `DATABASE_URL=... bun run seed`.
   The migration creates the `gatchapom_app` role with no password, so nothing
   secret enters migration history.

2. **Give that role a login.**

   ```sql
   ALTER ROLE "gatchapom_app" LOGIN PASSWORD '<generated>';
   ```

   Do this in SQL, not in a provider's console. A role created in the Neon
   console is granted membership of `neon_superuser`, which carries
   `BYPASSRLS`, and a role with that attribute skips every policy here. The
   hardening migration refuses to run against a `gatchapom_app` that is a
   superuser or has `BYPASSRLS`, and re-asserts the attributes where it is
   allowed to, but it can only do that when it is run — so do not create the
   role any other way.

3. **Point the application at that role, not at the migrate role.** This is the
   step with no error message. There is one `DATABASE_URL` in this repository,
   because Prisma 7 reads the migration URL from `prisma.config.ts` and has no
   `--url` flag, so the privileged URL has to be the one with that name. If the
   deployed app gets the same value the migration did, every policy in the
   schema is skipped. So: set `DATABASE_URL` in the hosting environment to the
   `gatchapom_app` URL, and keep the migrate URL out of it.

   Two things catch it if this goes wrong. `withUser` checks
   `row_security_active` on every transaction and throws, and the API's
   `/health` route answers `503 ISOLATION NOT ENFORCED` without needing anyone
   to sign in.

4. **A Clerk application.** Set its publishable and secret keys, and the webhook
   secret if the webhook route is used. Everything else in `.env.example` is
   optional and degrades to the feature being off.

5. **Vercel.** The app is `apps/app` and the API is `apps/api`; each needs its
   own project with that root directory and the Next.js preset. Everything else
   is left on the defaults — Vercel reads the monorepo's `turbo.json` and
   installs from the root by itself.

6. **A `.vercelignore`.** There is one in the repository root and it is not
   optional. `vercel deploy` ignores `.gitignore` entirely; see below for what
   that uploaded before the file existed.

7. **Smoke test.**

   ```bash
   node scripts/smoke.mjs https://<app host> https://<api host>
   ```

   Three checks, no account needed: the app answers, an anonymous visitor to
   `/focus` is sent to sign in rather than to a 500, and row-level security is
   in force for the connection production is using. A 500 on the second usually
   means the Clerk keys are missing rather than that anything is broken.

   Against a deployment behind Vercel Authentication, add
   `VERCEL_AUTOMATION_BYPASS_SECRET` — otherwise Vercel's login answers every
   request and the first two checks mean nothing. The script says so rather
   than guessing.

### Where it is deployed now

| | Project | URL |
|---|---|---|
| **v2, the app, live** | `gatchapom` | `https://www.gatchapom.com` (the apex redirects to it) |
| v2, the API | `gatchapom-api` | `https://gatchapom-api.vercel.app` |
| v1, still public | `gatchapom-prod` | https://v1.gatchapom.com and https://gatchapom-prod.vercel.app |

v1 left `gatchapom.com` on 2026-12-25. Its source is kept on the `v1` branch,
and `main` is v2. `gatchapom.com` and `www` moved to the `gatchapom` project
rather than `gatchapom-prod` being repointed, so that project still serves v1.
On 2026-12-26 it was given `v1.gatchapom.com` (a CNAME in Cloudflare) so v1
stays reachable at a proper address.

Production signs in through a Clerk *production* instance on `gatchapom.com`
(`clerk.gatchapom.com` and `accounts.gatchapom.com`, with the mail records
beside them, are CNAMEs in Cloudflare). Its keys only work on that domain, so
sign-in fails on `gatchapom.vercel.app`; previews keep the development
instance's keys. Google sign-in is off in production until it has its own
OAuth client — the development instance borrows Clerk's shared one, which does
not exist in production. Admin is a `role` on the `user` row, keyed by Clerk
user id, and production ids are new: the first admin has to be promoted in SQL
after signing in once.

`gatchapom-prod` builds from the repository root with the Vite preset, and v2
has no Vite app there, so every push to `v2` failed its preview with
`vite: command not found`. The root `vercel.json` turns Git deployments off for
any project that builds this tree from the repository root, which is only
`gatchapom-prod`; the two v2 projects read the `vercel.json` in their own root
directory. The `v1` branch has no such setting, so `gatchapom-prod` still
builds it.

`gatchapom` deploys production from a push to `main` and a preview from any
other branch. `gatchapom-api` is still deployed from a workstation:

```bash
VERCEL_ORG_ID=<team> VERCEL_PROJECT_ID=<project> vercel deploy --prod --yes
```

It has no Git connection, because linking one through the API needs a GitHub
login connection this account does not have. Until someone connects it in the
dashboard its deployed source is a working tree, not a commit: the commit a
deployment reports is only what HEAD happened to be when the upload started.

### What the CLI uploads, and why there is a .vercelignore

`vercel deploy` does not read `.gitignore`. It uploads the working tree minus
its own built-in list — `.git`, `node_modules`, `.next`, `.vercel`,
`.env.local`, `.env.*.local` — plus whatever `.vercelignore` names. Before that
file existed, every deployment made from this machine carried, as deployment
source:

| Uploaded | What it is |
|---|---|
| `export/users/users.json` | 50 v1 users' email addresses and argon2 password hashes |
| `export/storage/**` | v1's sticker art, profile pictures and audio |
| `packages/database/.env` | the Neon `gatchapom_owner` URL, password and all |

`gatchapom_owner` is the one role on that project with `BYPASSRLS`, so that
last file is a key past every policy in the schema. `/export` leads
`.gitignore` with "NEVER commit" on it and is in `.git/info/exclude` too; none
of that reaches the CLI, which is not git. The root `.vercelignore` now repeats
every secret-bearing path and allows the `.env.example` files back in, and the
deployments made after it carry none of the above.

All of that is measured rather than assumed. Every deployment in both projects
was walked through `/v6/deployments/{id}/files`: a deployment Vercel built from
the GitHub clone has no uploaded tree at all and cannot carry any of this, and
of the ones built from this machine exactly five still hold 148 leaked files
each — `gatchapom` `dpl_F448XK6i…` and `dpl_6276txKM…`, `gatchapom-api`
`dpl_2vdkYg5B…`, `dpl_DPvNd3td…` and `dpl_9oG9t2nm…`. The source is not served
to the public: `/_src` on a deployment redirects to the Vercel dashboard, so
the audience is whoever can sign in to the account. All five have since been
deleted, and the `gatchapom_owner` password was rotated on 2026-12-25, so the
URL they carried no longer opens anything. Walked again that day, the only
deployments left that were built from this machine are the two current
production ones, and neither holds any of it.

### Deployment protection

Vercel Authentication is on for `gatchapom` with "all except custom domains".
Measured on 2026-12-25, that leaves `gatchapom.com`, `www.gatchapom.com` and
the project's own `gatchapom.vercel.app` alias public, and walls every preview
and every per-deployment URL. The alias serves the production build, whose
Clerk keys only work on `gatchapom.com`, so nobody can sign in there.
During the beta the wall covered **every** URL. Before
that it was briefly scoped to "production deployment URLs and all previews",
which sounds like the whole beta and is not: that setting leaves the project's
own `gatchapom.vercel.app` alias open, so the beta was reachable by anyone.

That mattered more than a public beta usually does, and it is why previews stay
walled. They run on a Clerk
*development* instance with email-code sign-in enabled as a first factor, and
on a development instance Clerk accepts the fixed code `424242` for any
`+clerk_test` address without sending mail. The e2e admin account is
`e2e-admin+clerk_test@example.com`. Anyone who guessed that address could have
signed in as an administrator with a code that is written in this repository —
no password involved.

Automation gets through with the project's Protection Bypass for Automation
secret, kept in the repo-root `.env.local` as
`VERCEL_AUTOMATION_BYPASS_SECRET`:

```bash
node --env-file=.env.local scripts/smoke.mjs \
  https://gatchapom.vercel.app https://gatchapom-api.vercel.app
```

Without it, `scripts/smoke.mjs` says so rather than reporting a broken app.

`gatchapom-api` is protected the same way, and shares the one bypass secret,
so `VERCEL_AUTOMATION_BYPASS_SECRET` covers both projects. Its four routes and
what each would have given an anonymous caller:

| Route | Without the wall |
|---|---|
| `GET /health` | `OK`, or `ISOLATION NOT ENFORCED` / `DATABASE UNREACHABLE` with a status. No row data either way. |
| `GET /cron/keep-alive` | `OK`. It runs `SELECT 1` and nothing else — no secret check, so anyone could call it and keep the Neon compute awake. This is the one the wall actually buys something on. |
| `POST /webhooks/auth` | Rejected unless the svix signature verifies against `CLERK_WEBHOOK_SECRET`. |
| `POST /webhooks/payments` | Rejected unless the Stripe signature verifies. |

Vercel's scheduled cron invocations are exempt from deployment protection, so
the nightly `/cron/keep-alive` still runs.

Without the secret, `scripts/smoke.mjs` now reports 1/3 and says Vercel's
login answered both of the last two checks, rather than printing the login
page's HTML as though it were a health response.

## Parity with v1

Every line of v1's README feature list, and what became of it. Three of them
are blocked on permission rather than on work, and they are marked as blocked
rather than quietly dropped.

### Pomodoro timer

| v1 said | v2 |
|---|---|
| Customizable work/break cycles (default 25/5/15 minutes) | **Yes.** `/settings`. The defaults are the same. These decide what the Focus page suggests and nothing else — see the note below. |
| Long break intervals after 4 cycles | **Yes.** The long break follows every fourth completion, and the count is the server's `completed_sessions`, not a setting. |
| Visual and audio notifications | **Yes.** The countdown is the visual one. The audio is v1's alarm while you wear a 100Devs pack, and a sine tone generated in the browser on the plain theme, both at the chosen volume. |
| Background timer tracking | **Yes, and more so.** The session lives in the database, so closing the tab does not pause it, lose it or let it finish early. v1 tracked it in the browser. |
| Built-in YouTube player featuring ChrisPNugget's beats | **Yes, with the 100Devs theme.** The music button at the bottom right: the seven albums v1 queued, the Lofi stream and the one hosted track. It embeds the playlists and lets YouTube's player queue them, so unlike v1 it ships no API key. v1's "paste your own URL" is not carried over. |
| Leon's sound bites when unlocking certain stickers | **Yes.** The same eight stickers play the same eight clips, one after another when a purchase draws several, and again when you click one in the store or your collection. `sticker.sound_key`. |

### Gacha store

| v1 said | v2 |
|---|---|
| Earn Micro Leons through completed sessions | **Yes, with the 100Devs theme.** Sessions pay by the minute with a bonus on every fourth. The balance is headed "Micro Leons", with the icon, while you wear a 100Devs pack, and plain "Balance" otherwise: the name belongs to the theme, not to the ledger. |
| Buy and open sticker packs with animated experience | **Yes.** `/store`. The drawn cards reveal one after another, with v1's confetti on a 100Devs pack. The draw itself is the server's, with `crypto.randomInt`, and every card is recorded. |
| Track your collection progress | **Yes.** `/collection` shows how many stickers you hold, and how many distinct ones out of the whole catalogue — progress, not just a tally — plus the counts on the dashboard. |

### Sticker collections

| v1 said | v2 |
|---|---|
| 100 Devs themed stickers (Twitch & Discord) | **Yes.** 113 of them in two packs, 18 Twitch and 95 Discord, with flat odds because v1 had no rarity. `microLeon.png` is the currency icon and is not rollable; in v1 a bad metadata row made it so. The five starter stickers still have no art and render as their names. Nobody's v1 collection is imported: v2 opened with no data. |
| Use stickers in chat messages | **Yes.** `/rooms/commons`. A sticker has to be one you own, which a foreign key onto your collection enforces. |

### User features

| v1 said | v2 |
|---|---|
| Secure authentication | **Yes.** Clerk, and the database never trusts the browser's claim about who it is: the identity comes from `auth()` on the server and is set per transaction. |
| Customizable profiles | **Yes.** Name and picture through Clerk, timer preferences at `/settings`. |
| Saved preferences and collections | **Yes**, and kept apart. v1 stored preferences, balance and collection together in one Appwrite account preference, which is why the browser could write the balance. Here preferences are columns, the collection is a table, and the balance is not stored at all. |

**The note about preferences.** v1's timer settings were load-bearing: the
long-break interval decided when the 50-coin bonus paid, so setting it to 1
paid the bonus every session. In v2 the four preference columns are
presentation only. What a session actually runs for is
`focus_session.planned_minutes`, which the server range-checks and stamps with
its own clock, and when the bonus falls is `completed_sessions`, which only the
server increments. Same feature, no longer a lever on the economy.

## Themes, art and sound

v1 was one thing: 100Devs stickers, Leon Noel's sound bites, ChrisPNugget's
music and a currency called Micro Leons. v2 first shipped without any of it,
because none of it was licensed. On 2026-12-26 Alex decided to bring it over
as it was in v1, which was already serving all of it publicly. It is still
other people's work: the stickers are the 100Devs community's Twitch and
Discord emotes, the voice is Leon's and the music is ChrisPNugget's.

It came back as a *theme*, so that it is not the whole app:

- **A pack names a theme.** `pack.theme` is a key into the list in
  `apps/app/app/lib/themes.ts`, which says what a theme is: its label, what
  the balance is headed and its icon, the alarm, whether a pull throws
  confetti, and the music. The colours are the `[data-theme="…"]` rules at
  the end of `apps/app/app/styles.css`. Several packs can share a theme, as
  the two 100Devs packs do.
- **A user wears a pack.** `user.current_pack_id`, null for the plain theme.
  Opening a pack switches to it; `/settings` and the button on each pack in
  `/store` switch without opening one. It is presentation only. The
  collection shows every pack whatever is worn.
- **Adding a theme later** is a new entry in `themes.ts`, its CSS rules, and
  packs seeded with its key. A key the app does not know falls back to plain.

The files are in `apps/app/public/packs/100devs`, and
`sticker.image_key` / `sticker.sound_key` are paths under `public/`. A key
that is not under `packs/` has no file behind it, which is the case for the
five starter stickers, and renders as the sticker's name. The catalogue itself
is seeded from `packages/database/prisma/catalogue/100devs.json`, which is
metadata only: CI has no `export/` directory to read. The admin form still
uploads nothing; a new pack's files are added to the repository.

The `20261226060000_pack_themes` migration is additive, and it has to be
applied **before** the code that reads it is deployed, because every signed-in
page selects from `user`.
