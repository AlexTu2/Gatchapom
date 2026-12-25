# End-to-end specs — **never run**

Two specs live here, one per plan gate:

| File | Gate |
|---|---|
| `earn-and-open.spec.ts` | Phase 3 — "a Playwright 'earn, then open a pack' test passes on the beta URL" |
| `stickers.spec.ts` | Phase 4 — "a two-browser test shows a sent sticker in the second browser and rejects an unowned one" |

**Neither has ever been executed.** They are written so the gates are
executable rather than still to be designed, and this file exists so nobody
reads a committed spec as a passing one. Nothing in CI runs them.

## What they need before they can run

1. **A deployment.** `E2E_BASE_URL` must point at a running app with a
   migrated, seeded database. There is deliberately no `webServer` in
   `playwright.config.ts`: the gate says "on the beta URL".
2. **Two Clerk accounts**, as `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD` and
   `E2E_MEMBER_EMAIL` / `E2E_MEMBER_PASSWORD`. The first must be an admin,
   which is a database edit — there is no route that grants it:
   ```sql
   UPDATE "user" SET role = 'ADMIN' WHERE id = '<clerk user id>';
   ```
   The user has to sign in once before that row exists.
3. **Browsers**: `bunx playwright install chromium`.
4. **`@clerk/testing`**, almost certainly. Clerk's bot protection refuses
   automated sign-ins without a testing token, so `signIn` in `helpers.ts`
   will likely fail on the first attempt. The fix is `clerkSetup()` in a
   global setup plus `setupClerkTestingToken({ page })` before each `goto`.
   It is not installed, because installing a dependency to support a spec that
   cannot run yet is worse than writing down what it will need.

Then:

```sh
E2E_BASE_URL=https://… \
E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… \
E2E_MEMBER_EMAIL=… E2E_MEMBER_PASSWORD=… \
bun run test:e2e
```

## Things that will surprise whoever runs them first

- **They take about twelve minutes.** The focus spec waits out a real
  ten-minute session. The server stamps start and finish and allows five
  seconds of skew, so there is no way to hurry it — and a switch that could
  is the precise thing v1 got wrong.
- **The seeded starter pack costs 40 coins and ten minutes earns 4.** Earning
  one honestly is a hundred minutes, so the spec creates a four-coin pack
  through `/admin/catalogue` first. That is why it needs an admin.
- **The specs must run in order.** `stickers.spec.ts` needs the admin account
  to own a sticker, which `earn-and-open.spec.ts` arranges. It does not care
  which one — it reads the composer's picker and uses whatever is there — so
  the two files share no names, only that precondition. `workers: 1` and
  `fullyParallel: false` are set for that and because both drive the same two
  accounts.
- **Each run leaves rows behind** — a pack, a sticker, a session, a ledger
  entry, a message. Nothing is torn down: the ledger is append-only by GRANT,
  so a test cannot clean up after itself even if it wanted to. Pack and
  sticker codes carry a per-run suffix so repeat runs do not collide.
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
