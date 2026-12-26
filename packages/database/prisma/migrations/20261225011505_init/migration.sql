-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('MEMBER', 'ADMIN');

-- CreateEnum
CREATE TYPE "ledger_reason" AS ENUM ('SESSION_REWARD', 'STREAK_BONUS', 'PACK_PURCHASE', 'ADMIN_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "focus_session_state" AS ENUM ('RUNNING', 'COMPLETED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "rarity" AS ENUM ('COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY');

-- CreateTable
CREATE TABLE "user" (
    "id" TEXT NOT NULL,
    "role" "user_role" NOT NULL DEFAULT 'MEMBER',
    "display_name" TEXT,
    "avatar_url" TEXT,
    "completed_sessions" INTEGER NOT NULL DEFAULT 0,
    "work_minutes" INTEGER NOT NULL DEFAULT 25,
    "short_break_minutes" INTEGER NOT NULL DEFAULT 5,
    "long_break_minutes" INTEGER NOT NULL DEFAULT 15,
    "volume" INTEGER NOT NULL DEFAULT 50,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entry" (
    "id" BIGSERIAL NOT NULL,
    "user_id" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" "ledger_reason" NOT NULL,
    "focus_session_id" TEXT,
    "pack_opening_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "focus_session" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "planned_minutes" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "earns_at" TIMESTAMP(3) NOT NULL,
    "ended_at" TIMESTAMP(3),
    "state" "focus_session_state" NOT NULL DEFAULT 'RUNNING',
    "completion_number" INTEGER,

    CONSTRAINT "focus_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pack" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price_coins" INTEGER NOT NULL,
    "card_count" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sticker" (
    "id" TEXT NOT NULL,
    "pack_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rarity" "rarity" NOT NULL DEFAULT 'COMMON',
    "weight" INTEGER NOT NULL DEFAULT 1,
    "image_key" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sticker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pack_opening" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "pack_id" TEXT NOT NULL,
    "paid_coins" INTEGER NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pack_opening_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pack_opening_card" (
    "id" TEXT NOT NULL,
    "opening_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "sticker_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "pack_opening_card_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_sticker" (
    "user_id" TEXT NOT NULL,
    "sticker_id" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "first_owned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sticker_pkey" PRIMARY KEY ("user_id","sticker_id")
);

-- CreateTable
CREATE TABLE "room" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message" (
    "id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "body" TEXT,
    "sticker_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ledger_entry_user_id_created_at_idx" ON "ledger_entry"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "focus_session_user_id_started_at_idx" ON "focus_session"("user_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "pack_code_key" ON "pack"("code");

-- CreateIndex
CREATE UNIQUE INDEX "sticker_code_key" ON "sticker"("code");

-- CreateIndex
CREATE INDEX "sticker_pack_id_active_idx" ON "sticker"("pack_id", "active");

-- CreateIndex
CREATE INDEX "pack_opening_user_id_opened_at_idx" ON "pack_opening"("user_id", "opened_at");

-- CreateIndex
CREATE INDEX "pack_opening_card_user_id_idx" ON "pack_opening_card"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "pack_opening_card_opening_id_position_key" ON "pack_opening_card"("opening_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "room_slug_key" ON "room"("slug");

-- CreateIndex
CREATE INDEX "message_room_id_created_at_idx" ON "message"("room_id", "created_at");

-- AddForeignKey
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_focus_session_id_fkey" FOREIGN KEY ("focus_session_id") REFERENCES "focus_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_pack_opening_id_fkey" FOREIGN KEY ("pack_opening_id") REFERENCES "pack_opening"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "focus_session" ADD CONSTRAINT "focus_session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sticker" ADD CONSTRAINT "sticker_pack_id_fkey" FOREIGN KEY ("pack_id") REFERENCES "pack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pack_opening" ADD CONSTRAINT "pack_opening_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pack_opening" ADD CONSTRAINT "pack_opening_pack_id_fkey" FOREIGN KEY ("pack_id") REFERENCES "pack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pack_opening_card" ADD CONSTRAINT "pack_opening_card_opening_id_fkey" FOREIGN KEY ("opening_id") REFERENCES "pack_opening"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pack_opening_card" ADD CONSTRAINT "pack_opening_card_sticker_id_fkey" FOREIGN KEY ("sticker_id") REFERENCES "sticker"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_sticker" ADD CONSTRAINT "user_sticker_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_sticker" ADD CONSTRAINT "user_sticker_sticker_id_fkey" FOREIGN KEY ("sticker_id") REFERENCES "sticker"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_sticker_id_fkey" FOREIGN KEY ("sticker_id") REFERENCES "sticker"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- ===========================================================================
-- Everything below this line is hand-written and is the point of the phase.
-- Prisma's schema language cannot express check constraints, partial indexes,
-- roles or row-level security, so they live here and ship through
-- `prisma migrate deploy` like any other migration.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Invariants the application must not be trusted to keep
-- ---------------------------------------------------------------------------

-- A session is 10 to 60 minutes. v1 let a localStorage flag make it 25 seconds.
ALTER TABLE "focus_session"
  ADD CONSTRAINT "focus_session_planned_minutes_range"
  CHECK ("planned_minutes" BETWEEN 10 AND 60);

-- A completed session has an end and a completion number; a running one has
-- neither. This is what makes the every-fourth bonus countable.
ALTER TABLE "focus_session"
  ADD CONSTRAINT "focus_session_state_shape"
  CHECK (
    (state = 'RUNNING'   AND "ended_at" IS NULL     AND "completion_number" IS NULL)
 OR (state = 'COMPLETED' AND "ended_at" IS NOT NULL AND "completion_number" IS NOT NULL)
 OR (state = 'ABANDONED' AND "ended_at" IS NOT NULL AND "completion_number" IS NULL)
  );

-- One running session per user. Prisma cannot express a partial unique index.
CREATE UNIQUE INDEX "focus_session_one_running_per_user"
  ON "focus_session" ("user_id")
  WHERE (state = 'RUNNING');

-- Every ledger row names exactly the cause its reason implies, so a payout can
-- always be traced back to the session or the opening that produced it.
ALTER TABLE "ledger_entry"
  ADD CONSTRAINT "ledger_entry_cause_matches_reason"
  CHECK (
    (reason IN ('SESSION_REWARD', 'STREAK_BONUS')
      AND "focus_session_id" IS NOT NULL AND "pack_opening_id" IS NULL)
 OR (reason = 'PACK_PURCHASE'
      AND "pack_opening_id" IS NOT NULL AND "focus_session_id" IS NULL)
 OR (reason = 'ADMIN_ADJUSTMENT'
      AND "pack_opening_id" IS NULL AND "focus_session_id" IS NULL)
  );

-- Earnings credit, purchases debit, and nothing is a no-op.
ALTER TABLE "ledger_entry"
  ADD CONSTRAINT "ledger_entry_delta_sign_matches_reason"
  CHECK (
    (reason IN ('SESSION_REWARD', 'STREAK_BONUS') AND delta > 0)
 OR (reason = 'PACK_PURCHASE' AND delta < 0)
 OR (reason = 'ADMIN_ADJUSTMENT' AND delta <> 0)
  );

-- A session pays its reward and its bonus at most once each.
CREATE UNIQUE INDEX "ledger_entry_one_row_per_session_reason"
  ON "ledger_entry" ("focus_session_id", reason)
  WHERE ("focus_session_id" IS NOT NULL);

ALTER TABLE "sticker"      ADD CONSTRAINT "sticker_weight_positive"   CHECK (weight > 0);
ALTER TABLE "pack"         ADD CONSTRAINT "pack_price_non_negative"   CHECK ("price_coins" >= 0);
ALTER TABLE "pack"         ADD CONSTRAINT "pack_card_count_positive"  CHECK ("card_count" > 0);
ALTER TABLE "user_sticker" ADD CONSTRAINT "user_sticker_count_positive" CHECK (count > 0);
ALTER TABLE "pack_opening" ADD CONSTRAINT "pack_opening_paid_non_negative" CHECK ("paid_coins" >= 0);

-- A drawn card must belong to the same user as its opening. The column is
-- denormalised so the security policy stays a column comparison rather than a
-- subquery, and this composite foreign key is what keeps the copy honest.
-- The composite target the foreign key below needs.
ALTER TABLE "pack_opening" ADD CONSTRAINT "pack_opening_id_user_id_key" UNIQUE (id, "user_id");

ALTER TABLE "pack_opening_card"
  ADD CONSTRAINT "pack_opening_card_opening_user_fk"
  FOREIGN KEY ("opening_id", "user_id")
  REFERENCES "pack_opening" (id, "user_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- The application role
--
-- Created without LOGIN and without a password on purpose: a credential must
-- never sit in migration history. Whoever deploys grants login separately
--   ALTER ROLE "gatchapom_app" LOGIN PASSWORD '...';
-- which is why the migrate URL and the runtime URL are different users.
--
-- It is deliberately not the owner of any table, is not a superuser and does
-- not have BYPASSRLS, because all three would skip the policies below.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gatchapom_app') THEN
    CREATE ROLE "gatchapom_app" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- CONNECT is granted to PUBLIC by default, so this is redundant on a stock
-- Postgres and load-bearing on any database where that default was revoked.
-- The database is named dynamically because CI and Neon do not agree on it.
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO "gatchapom_app"', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO "gatchapom_app";

-- ---------------------------------------------------------------------------
-- Row-level security
--
-- The identity comes from `app.user_id`, set per transaction with
--   SELECT set_config('app.user_id', $1, true)
-- The third argument is what makes it transaction-local; a session-level
-- setting would leak between requests sharing a pooled connection.
--
-- `current_setting('app.user_id', true)` is NULL when unset, so every
-- comparison below is NULL and therefore denies. Absence of an identity is
-- never a wildcard.
--
-- Note what is NOT granted: the ledger, openings and drawn cards have no
-- UPDATE or DELETE policy at all. Under RLS an operation with no matching
-- policy is refused, so the ledger is append-only for the application — the
-- database enforces it, not a convention.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "app_current_user_id"() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT current_setting('app.user_id', true) $$;

CREATE FUNCTION "app_current_user_is_admin"() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM "user"
      WHERE id = current_setting('app.user_id', true)
        AND role = 'ADMIN'
    )
  $$;

-- --- own-row tables -------------------------------------------------------

ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON "user" TO "gatchapom_app";
CREATE POLICY "user_select_own" ON "user" FOR SELECT
  USING (id = "app_current_user_id"());
CREATE POLICY "user_insert_self" ON "user" FOR INSERT
  WITH CHECK (id = "app_current_user_id"());
-- A user may edit their own presentation fields. role is protected by a
-- trigger below, because WITH CHECK cannot see the previous row.
CREATE POLICY "user_update_own" ON "user" FOR UPDATE
  USING (id = "app_current_user_id"())
  WITH CHECK (id = "app_current_user_id"());

ALTER TABLE "ledger_entry" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON "ledger_entry" TO "gatchapom_app";
GRANT USAGE, SELECT ON SEQUENCE "ledger_entry_id_seq" TO "gatchapom_app";
CREATE POLICY "ledger_entry_select_own" ON "ledger_entry" FOR SELECT
  USING ("user_id" = "app_current_user_id"());
CREATE POLICY "ledger_entry_insert_own" ON "ledger_entry" FOR INSERT
  WITH CHECK ("user_id" = "app_current_user_id"());

ALTER TABLE "focus_session" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON "focus_session" TO "gatchapom_app";
CREATE POLICY "focus_session_select_own" ON "focus_session" FOR SELECT
  USING ("user_id" = "app_current_user_id"());
CREATE POLICY "focus_session_insert_own" ON "focus_session" FOR INSERT
  WITH CHECK ("user_id" = "app_current_user_id"());
CREATE POLICY "focus_session_update_own" ON "focus_session" FOR UPDATE
  USING ("user_id" = "app_current_user_id"())
  WITH CHECK ("user_id" = "app_current_user_id"());

ALTER TABLE "pack_opening" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON "pack_opening" TO "gatchapom_app";
CREATE POLICY "pack_opening_select_own" ON "pack_opening" FOR SELECT
  USING ("user_id" = "app_current_user_id"());
CREATE POLICY "pack_opening_insert_own" ON "pack_opening" FOR INSERT
  WITH CHECK ("user_id" = "app_current_user_id"());

ALTER TABLE "pack_opening_card" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON "pack_opening_card" TO "gatchapom_app";
CREATE POLICY "pack_opening_card_select_own" ON "pack_opening_card" FOR SELECT
  USING ("user_id" = "app_current_user_id"());
CREATE POLICY "pack_opening_card_insert_own" ON "pack_opening_card" FOR INSERT
  WITH CHECK ("user_id" = "app_current_user_id"());

ALTER TABLE "user_sticker" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON "user_sticker" TO "gatchapom_app";
CREATE POLICY "user_sticker_select_own" ON "user_sticker" FOR SELECT
  USING ("user_id" = "app_current_user_id"());
CREATE POLICY "user_sticker_insert_own" ON "user_sticker" FOR INSERT
  WITH CHECK ("user_id" = "app_current_user_id"());
CREATE POLICY "user_sticker_update_own" ON "user_sticker" FOR UPDATE
  USING ("user_id" = "app_current_user_id"())
  WITH CHECK ("user_id" = "app_current_user_id"());

-- --- shared tables --------------------------------------------------------

-- Chat is shared, so reads are not restricted to the author — Phase 4 needs a
-- second browser to see a sent sticker. Writes are still the author's own, and
-- an identity is required even to read.
ALTER TABLE "message" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON "message" TO "gatchapom_app";
CREATE POLICY "message_select_identified" ON "message" FOR SELECT
  USING ("app_current_user_id"() IS NOT NULL);
CREATE POLICY "message_insert_own" ON "message" FOR INSERT
  WITH CHECK ("user_id" = "app_current_user_id"());
CREATE POLICY "message_delete_own" ON "message" FOR DELETE
  USING ("user_id" = "app_current_user_id"());

ALTER TABLE "room" ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON "room" TO "gatchapom_app";
CREATE POLICY "room_select_identified" ON "room" FOR SELECT
  USING ("app_current_user_id"() IS NOT NULL);
CREATE POLICY "room_write_admin" ON "room" FOR ALL
  USING ("app_current_user_is_admin"())
  WITH CHECK ("app_current_user_is_admin"());

-- --- catalogue: everyone reads, only an admin writes ----------------------
-- This is where v1 showed "Upload Stickers" to every signed-in user.

ALTER TABLE "pack" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON "pack" TO "gatchapom_app";
CREATE POLICY "pack_select_identified" ON "pack" FOR SELECT
  USING ("app_current_user_id"() IS NOT NULL);
CREATE POLICY "pack_write_admin" ON "pack" FOR ALL
  USING ("app_current_user_is_admin"())
  WITH CHECK ("app_current_user_is_admin"());

ALTER TABLE "sticker" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON "sticker" TO "gatchapom_app";
CREATE POLICY "sticker_select_identified" ON "sticker" FOR SELECT
  USING ("app_current_user_id"() IS NOT NULL);
CREATE POLICY "sticker_write_admin" ON "sticker" FOR ALL
  USING ("app_current_user_is_admin"())
  WITH CHECK ("app_current_user_is_admin"());

-- ---------------------------------------------------------------------------
-- A user may not promote themselves
-- ---------------------------------------------------------------------------

CREATE FUNCTION "user_role_is_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'role is not self-assignable';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "user_role_is_immutable"
  BEFORE UPDATE ON "user"
  FOR EACH ROW EXECUTE FUNCTION "user_role_is_immutable"();
