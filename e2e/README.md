# End-to-end specs

Three specs across two files, one file per plan gate:

| File | Gate |
|---|---|
| `earn-and-open.spec.ts` | Phase 3 — "a Playwright 'earn, then open a pack' test passes on the beta URL" |
| `stickers.spec.ts` | Phase 4 — "a two-browser test shows a sent sticker in the second browser and rejects an unowned one" |

**All three passed on 2026-12-25**, against a production build (`bun run build`
then `bun run start`) on `http://localhost:3000`, talking to the Neon
`gatchapom-v2` database as the `gatchapom_app` role. Run time 10.8 minutes, of
which 10.3 is the focus spec waiting out a real session. Nothing in CI runs
them — they need a running app and two real Clerk accounts, so they stay a
manual gate.

Read the Phase 3 gate carefully before calling it closed: it says "on the beta
URL", and there is no beta URL yet — the deployment is deferred to Phase 6. A
local production build exercises the same code against the same database, so
the specs are doing their job, but the clause stays open until they have been
run against a deployment.

What the database held afterwards, which is the gate restated in rows:

| | |
|---|---|
| `focus_session` | 1, `COMPLETED` |
| `ledger_entry` | `SESSION_REWARD +4` carrying the session id, `PACK_PURCHASE −4` carrying the opening id |
| `pack_opening` | 1 |
| `user_sticker` | 1 |
| `message` | 2 |

## What they need

1. **A running app.** `E2E_BASE_URL` must point at one with a migrated, seeded
   database. There is deliberately no `webServer` in `playwright.config.ts`:
   the gate says "on the beta URL", so the server is somebody else's problem.
   A local `bun run start` is enough to run them; `bun --bun next dev` is not,
   because Turbopack's dev server fails to load the `node:crypto` chunk and
   every page 500s.
2. **Two Clerk accounts**, as `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` and
   `E2E_MEMBER_EMAIL` / `E2E_MEMBER_PASSWORD`. Use `+clerk_test` addresses on a
   development instance — see the sign-in note below. The first must be an
   admin, which is a database edit; there is no route that grants it:
   ```sql
   UPDATE "user" SET role = 'ADMIN' WHERE id = '<clerk user id>';
   ```
   The user has to sign in once before that row exists.
3. **Browsers**: `bunx playwright install chromium`.

The six variables are read from a gitignored `.env.local` at the repo root by
`playwright.config.ts` itself, because `playwright test` runs under Node, which
does not load it the way `bun` does. A variable already in the environment
wins, so they can also be passed in:

```sh
E2E_BASE_URL=https://… \
E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… \
E2E_MEMBER_EMAIL=… E2E_MEMBER_PASSWORD=… \
bun run test:e2e
```

Do not pipe that command into `head` or any other short reader. The list
reporter writes a line per test only as each one finishes, so for the first
ten minutes there is nothing to read anyway, and a truncating reader leaves no
way to tell a run that is waiting from one that is stuck. Read the file the
run writes instead, and ask the database: rows appear within the first minute
if sign-in worked.

## Signing in

Clerk asks for a six-digit code the first time it sees a device, and a fresh
Playwright profile is always a new device — so this is asked on every run, of
every account. Both accounts are `+clerk_test` addresses on a development
instance, where Clerk sends no mail and accepts the fixed code `424242`;
`helpers.ts` types that. This is Clerk's documented path for automated sign-in,
not a setting that weakens the instance, and it does nothing on a production
instance unless Test mode is on there.

Two other things in `helpers.ts` are there because Clerk's form has more on it
than it looks: the "Continue" button is matched `exact`, because a development
instance also renders "Continue with Google", and the password field is matched
as `input#password-field` rather than by label, because the "Show password"
toggle is also labelled for it. Both were strict-mode violations.

`@clerk/testing` is still not installed. Clerk's bot protection has not refused
this instance; if it starts to, the fix is `clerkSetup()` in a global setup plus
`setupClerkTestingToken({ page })` before each `goto`.

## Things that surprise whoever runs them

- **They take about eleven minutes.** The focus spec waits out a real ten-minute
  session. The server stamps start and finish and allows five seconds of skew,
  so there is no way to hurry it — and a switch that could is the precise thing
  v1 got wrong.
- **The seeded starter pack costs 40 coins and ten minutes earns 4.** Earning
  one honestly is a hundred minutes, so the spec creates a four-coin pack
  through `/admin/catalogue` first. That is why it needs an admin.
- **The specs must run in order.** `stickers.spec.ts` needs the admin account
  to own a sticker, which `earn-and-open.spec.ts` arranges. It does not care
  which one — it reads the composer's picker and uses whatever is there — so
  the two files share no names, only that precondition. `workers: 1` and
  `fullyParallel: false` are set for that and because both drive the same two
  accounts.
- **Each run leaves rows behind** — a pack, a sticker, a session, two ledger
  entries, an opening, a message. Nothing is torn down: the ledger is
  append-only by GRANT, so a test cannot clean up after itself even if it
  wanted to. Pack and sticker codes carry a per-run suffix so repeat runs do
  not collide. The bonus lands on every fourth completion and the account's
  count carries across runs, so the earning assertion accepts 4 or 54 and
  nothing else.
- **The `commons` room will eventually need clearing.** `readRoom` returns the
  newest `CHAT.pageSize` messages — 100 — and each run adds three. Once the
  room is at the cap, a new message pushes an old one out of the transcript,
  and the two "one more than before" assertions can stop seeing an increase
  for reasons that have nothing to do with the code. Delete the room's rows
  when that day comes; it is not something the specs can do for themselves,
  since nothing grants them a way to.
- **"Rejects an unowned one" is tested by replaying a request, not by
  pressing a button.** The composer only offers stickers you own, so there is
  no button for the member to press. The spec therefore captures the server
  action request the admin sends, strips the admin's cookie, and replays it
  from the member's context — same action, same sticker id, different session
  — then asserts nothing was written. If Next.js changes how server actions
  are addressed, that is the part that will need rewriting.

  The refusal itself — `message_sticker_is_owned_fk` — is also proved in
  `packages/database/__tests__/chat.test.ts`, which inserts the row directly
  as the app role with no application code in the way. Keep both: the replay
  shows the live app refuses it, the database test shows why.
