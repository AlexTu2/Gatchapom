-- ---------------------------------------------------------------------------
-- Preferences
--
-- v1's README promises "customizable work/break cycles (default 25/5/15)" and
-- "saved preferences", so Phase 5 ships a settings page that writes these
-- columns. Which means a form is now the thing deciding what goes in them, and
-- a form is exactly what this project keeps declining to trust.
--
-- The ranges below are the ones the form offers. Worth noting what they are
-- NOT: these columns are presentation only. The work length a session actually
-- runs for is `focus_session.planned_minutes`, which has its own 10-to-60 check
-- and is stamped with the clock by the server. Setting work_minutes to 10 and
-- then starting a session does not shorten the session; it changes what the
-- page suggests. v1's equivalent setting was load-bearing, which is how a
-- `longBreakInterval` of 1 came to pay the 50-coin bonus every single session.
-- ---------------------------------------------------------------------------

ALTER TABLE "user"
  ADD CONSTRAINT "user_timer_preferences_range"
  CHECK (
    "work_minutes" BETWEEN 10 AND 60
    AND "short_break_minutes" BETWEEN 1 AND 30
    AND "long_break_minutes" BETWEEN 5 AND 60
    AND volume BETWEEN 0 AND 100
  );

-- ---------------------------------------------------------------------------
-- And while a writer for this table is being added: narrow the grant
--
-- UPDATE was granted on the whole table. `role` is defended by a trigger and
-- `id` by the update policy's WITH CHECK, and both of those hold — but neither
-- column is one the application has any business writing, and a privilege it
-- does not hold cannot be lost to a future policy edit. `completed_sessions`
-- stays granted because completeFocusSession increments it.
-- ---------------------------------------------------------------------------

REVOKE UPDATE ON "user" FROM "gatchapom_app";
GRANT UPDATE (
  "display_name",
  "avatar_url",
  "work_minutes",
  "short_break_minutes",
  "long_break_minutes",
  volume,
  "completed_sessions",
  "updated_at"
) ON "user" TO "gatchapom_app";
