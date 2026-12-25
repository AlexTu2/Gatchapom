-- Make the database derive what the database can derive.
--
-- An adversarial review of the schema found that every policy here asked who
-- owns a row and none asked whether the row is true. Reproduced as
-- gatchapom_app, on a database built from empty, with row-level security in
-- force and the role neither superuser nor BYPASSRLS:
--
--   * a session could be inserted with earns_at already an hour in the past,
--     after which the genuine completeSession action paid it — v1's dev switch
--     restored one layer down;
--   * 4,000,000,000 coins could be inserted straight into the ledger, since
--     the only rule on an earning was its sign;
--   * user.completed_sessions was in the UPDATE grant, so the every-fourth
--     bonus was reachable by setting a counter to 3 — the same lever v1 had,
--     moved rather than removed;
--   * 99 of a LEGENDARY nobody had drawn could be written into user_sticker,
--     which is the table the chat ownership foreign key points at, so that key
--     proved nothing;
--   * author_name could say anything, including another user's name;
--   * ended_at could be 1970 and completion_number could be -42.
--
-- None of it is reachable from a browser: no server action accepts an amount,
-- a timestamp, a counter, a name or a quantity. All of it is reachable by
-- anything holding the application's connection string. The README said the
-- server decides the amounts and the clock and that the schema does not, which
-- was honest — but the schema can decide far more of it than it was, and where
-- it can, it should.
--
-- What is still not closed, and cannot be by a policy: the draw. The cards
-- come from crypto.randomInt in Node, so a holder of the connection can still
-- assert which sticker came out of a pack. What it can no longer do is get one
-- without paying the pack's real price. Closing that too means moving the draw
-- into Postgres, which contradicts the plan's own rule about where it lives.


-- ---------------------------------------------------------------------------
-- 1. A session's clock is the database's, at insert as well as at update
--
-- startFocusSession already derives both stamps from one now(); this says so
-- in a way that holds for anything else that writes the table. `AT TIME ZONE
-- 'UTC'` rather than a bare comparison because these columns are TIMESTAMP(3)
-- without a zone, and the comparison should not depend on the session's
-- TimeZone setting.
-- ---------------------------------------------------------------------------

DROP POLICY "focus_session_insert_own" ON "focus_session";
CREATE POLICY "focus_session_insert_own" ON "focus_session" FOR INSERT
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND state = 'RUNNING'
    AND ("started_at" AT TIME ZONE 'UTC')
        BETWEEN now() - interval '5 seconds' AND now() + interval '5 seconds'
    AND "earns_at" = "started_at" + make_interval(mins => "planned_minutes")
  );


-- ---------------------------------------------------------------------------
-- 2. A session may only finish when it is finished, and only once
--
-- The five seconds match ECONOMY.clockToleranceSeconds. completion_number is
-- derived rather than supplied: it must be one more than the number of this
-- user's other completed sessions, which is a number Postgres counts.
-- ---------------------------------------------------------------------------

DROP POLICY "focus_session_update_own" ON "focus_session";
CREATE POLICY "focus_session_update_own" ON "focus_session" FOR UPDATE
  USING ("user_id" = "app_current_user_id"() AND state = 'RUNNING')
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND ("ended_at" AT TIME ZONE 'UTC')
        BETWEEN now() - interval '5 seconds' AND now() + interval '5 seconds'
    AND (
      (state = 'ABANDONED' AND "completion_number" IS NULL)
      OR (
        state = 'COMPLETED'
        AND now() >= ("earns_at" AT TIME ZONE 'UTC') - interval '5 seconds'
        AND "completion_number" = 1 + (
          SELECT count(*)
          FROM "focus_session" AS already
          WHERE already."user_id" = "focus_session"."user_id"
            AND already.state = 'COMPLETED'
            AND already.id <> "focus_session".id
        )
      )
    )
  );

-- The shape check said a completed row has both stamps. It did not say they
-- made sense.
ALTER TABLE "focus_session"
  ADD CONSTRAINT "focus_session_stamps_are_sane"
  CHECK (
    ("ended_at" IS NULL OR "ended_at" >= "started_at")
    AND ("completion_number" IS NULL OR "completion_number" > 0)
  );


-- ---------------------------------------------------------------------------
-- 3. An earning is the amount the session earns, and the bonus falls on a
--    fourth
--
-- 10 coins per 25 minutes, rounded, which is rewardForMinutes in economy.ts.
-- The session must already be COMPLETED, which completeFocusSession satisfies
-- because it stamps the session before writing the rows. A debit still only
-- has to be negative: spending your own coins needs no envelope.
-- ---------------------------------------------------------------------------

DROP POLICY "ledger_entry_insert_own" ON "ledger_entry";
CREATE POLICY "ledger_entry_insert_own" ON "ledger_entry" FOR INSERT
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND (reason <> 'ADMIN_ADJUSTMENT' OR "app_current_user_is_admin"())
    AND (
      reason NOT IN ('SESSION_REWARD', 'STREAK_BONUS')
      OR EXISTS (
        SELECT 1
        FROM "focus_session" AS cause
        WHERE cause.id = "ledger_entry"."focus_session_id"
          AND cause."user_id" = "ledger_entry"."user_id"
          AND cause.state = 'COMPLETED'
          AND (
            (
              "ledger_entry".reason = 'SESSION_REWARD'
              AND "ledger_entry".delta
                  = round(cause."planned_minutes" * 10.0 / 25.0)::int
            )
            OR (
              "ledger_entry".reason = 'STREAK_BONUS'
              AND "ledger_entry".delta = 50
              AND cause."completion_number" % 4 = 0
            )
          )
      )
    )
    AND (
      reason <> 'PACK_PURCHASE'
      OR EXISTS (
        SELECT 1
        FROM "pack_opening" AS cause
        JOIN "pack" ON "pack".id = cause."pack_id"
        WHERE cause.id = "ledger_entry"."pack_opening_id"
          AND cause."user_id" = "ledger_entry"."user_id"
          AND "ledger_entry".delta = -"pack"."price_coins"
      )
    )
  );

-- The session side already had this. The opening side did not, so one pack
-- could carry any number of debit rows.
CREATE UNIQUE INDEX "ledger_entry_one_row_per_opening_reason"
  ON "ledger_entry" ("pack_opening_id", reason)
  WHERE "pack_opening_id" IS NOT NULL;


-- ---------------------------------------------------------------------------
-- 4. user.completed_sessions becomes a cache the application cannot write
--
-- It was in the column-level UPDATE grant because completeFocusSession
-- incremented it, and the bonus was keyed off it. The sessions table is the
-- source of truth now; this column follows it by trigger so the Focus page
-- still has a number to show without counting rows on every render.
-- ---------------------------------------------------------------------------

REVOKE UPDATE ON "user" FROM "gatchapom_app";
GRANT UPDATE (
  "display_name", "avatar_url",
  "work_minutes", "short_break_minutes", "long_break_minutes", "volume",
  "updated_at"
) ON "user" TO "gatchapom_app";

CREATE OR REPLACE FUNCTION "user_completed_sessions_follows"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.state = 'COMPLETED' AND OLD.state IS DISTINCT FROM 'COMPLETED' THEN
    UPDATE public."user"
       SET "completed_sessions" = (
             SELECT count(*)
             FROM public."focus_session"
             WHERE "user_id" = NEW."user_id" AND state = 'COMPLETED'
           )
     WHERE id = NEW."user_id";
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION "user_completed_sessions_follows"() FROM PUBLIC;

CREATE TRIGGER "user_completed_sessions_follows"
  AFTER UPDATE OF state ON "focus_session"
  FOR EACH ROW
  EXECUTE FUNCTION "user_completed_sessions_follows"();

-- A name long enough to break chat. author_name is capped at 200 and
-- postMessage copied display_name into it, so a 300-character name turned
-- every message that user sent into a constraint violation.
ALTER TABLE "user"
  ADD CONSTRAINT "user_display_name_length"
  CHECK ("display_name" IS NULL OR length("display_name") <= 200);


-- ---------------------------------------------------------------------------
-- 5. A collection entry has to come from a pack that was opened and paid for
--
-- This does not make the draw honest — the cards come from crypto.randomInt in
-- Node, so a holder of the connection can still choose which sticker a pack
-- yields. It makes the sticker have been in that pack, the pack have been
-- opened, and the opening have cost the pack's real price. Getting a
-- LEGENDARY now costs what a LEGENDARY costs.
-- ---------------------------------------------------------------------------

DROP POLICY "pack_opening_insert_own" ON "pack_opening";
CREATE POLICY "pack_opening_insert_own" ON "pack_opening" FOR INSERT
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND EXISTS (
      SELECT 1 FROM "pack"
      WHERE "pack".id = "pack_opening"."pack_id"
        AND "pack".active
        AND "pack"."price_coins" = "pack_opening"."paid_coins"
    )
  );

DROP POLICY "pack_opening_card_insert_own" ON "pack_opening_card";
CREATE POLICY "pack_opening_card_insert_own" ON "pack_opening_card" FOR INSERT
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND EXISTS (
      SELECT 1
      FROM "pack_opening" AS opening
      JOIN "sticker" ON "sticker".id = "pack_opening_card"."sticker_id"
      JOIN "pack" ON "pack".id = opening."pack_id"
      WHERE opening.id = "pack_opening_card"."opening_id"
        AND opening."user_id" = "pack_opening_card"."user_id"
        AND "sticker"."pack_id" = opening."pack_id"
        AND "pack_opening_card".position >= 0
        AND "pack_opening_card".position < "pack"."card_count"
    )
  );

DROP POLICY "user_sticker_insert_own" ON "user_sticker";
CREATE POLICY "user_sticker_insert_own" ON "user_sticker" FOR INSERT
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND "count" > 0
    AND "count" <= (
      SELECT count(*)
      FROM "pack_opening_card" AS drawn
      WHERE drawn."user_id" = "user_sticker"."user_id"
        AND drawn."sticker_id" = "user_sticker"."sticker_id"
    )
  );

-- Only `count` is granted now. sticker_id was in the key, and
-- message_sticker_is_owned_fk cascades on update — so changing it rewrote
-- `message`, a table this role has no UPDATE privilege on at all. That was the
-- same hole as hardening finding 3, one table over.
REVOKE UPDATE ON "user_sticker" FROM "gatchapom_app";
GRANT UPDATE ("count") ON "user_sticker" TO "gatchapom_app";

DROP POLICY "user_sticker_update_own" ON "user_sticker";
CREATE POLICY "user_sticker_update_own" ON "user_sticker" FOR UPDATE
  USING ("user_id" = "app_current_user_id"())
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND "count" > 0
    AND "count" <= (
      SELECT count(*)
      FROM "pack_opening_card" AS drawn
      WHERE drawn."user_id" = "user_sticker"."user_id"
        AND drawn."sticker_id" = "user_sticker"."sticker_id"
    )
  );


-- ---------------------------------------------------------------------------
-- 6. The name on a message is the author's own, written by the database
--
-- The previous migration said a sender "cannot write somebody else's name into
-- their own row". That was about postMessage, not about the privilege: INSERT
-- was granted table-wide and author_name was in it. Reproduced — a message
-- signed "Victor (admin)" by a different user, readable by everyone, because
-- readRoom deliberately renders author_name rather than joining `user`.
-- ---------------------------------------------------------------------------

REVOKE INSERT ON "message" FROM "gatchapom_app";
GRANT INSERT (id, "room_id", "user_id", body, "sticker_id", "created_at")
  ON "message" TO "gatchapom_app";

CREATE OR REPLACE FUNCTION "message_author_name_is_the_author"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW."author_name" := (
    SELECT "display_name" FROM public."user" WHERE id = NEW."user_id"
  );

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION "message_author_name_is_the_author"() FROM PUBLIC;

CREATE TRIGGER "message_author_name_is_the_author"
  BEFORE INSERT ON "message"
  FOR EACH ROW
  EXECUTE FUNCTION "message_author_name_is_the_author"();


-- ---------------------------------------------------------------------------
-- 7. A policy that looks like a capability and is not
--
-- room_write_admin was FOR ALL on admin, beside a grant of SELECT and nothing
-- else, so no write ever reached it: a policy cannot grant a privilege the
-- role does not hold. Measured as a genuine admin — insert, update and delete
-- all answered `permission denied for table room`.
--
-- Rooms are seeded, by the migrate role, and nothing in the product creates
-- one. So the policy goes rather than the grant arriving: a dead policy reads
-- like a feature.
-- ---------------------------------------------------------------------------

DROP POLICY "room_write_admin" ON "room";
