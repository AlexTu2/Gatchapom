-- ---------------------------------------------------------------------------
-- Hardening: six holes an adversarial review of 20261225011505_init found, and
-- that were then reproduced as the application role against a migrated
-- database. Each is fixed here and each has a test in rls.test.ts that is red
-- on the previous migration.
--
--   1. current_setting reads back as '' after the transaction commits, not as
--      NULL, so a pooled connection with no identity satisfied every
--      `IS NOT NULL` policy and could read all rooms, messages and the
--      catalogue.
--   2. user_insert_self constrained only `id`, so an application-role INSERT
--      could create its own row with role = 'ADMIN' and then write the
--      catalogue.
--   3. A ledger row could be rewritten after all: focus_session.id was
--      updatable and the foreign key is ON UPDATE CASCADE. Referential
--      integrity checks bypass row-level security by design.
--   4. Anyone could mint: ADMIN_ADJUSTMENT needs no cause row and no policy
--      restricted it to admins.
--   5. app_current_user_is_admin() was SECURITY DEFINER with no search_path,
--      so a temporary table named "user" made any member an admin.
--   6. ledger_entry's foreign key to focus_session checked only the session
--      id, not its owner, and the one-row-per-session unique index is global,
--      so a row naming a victim's session permanently consumed the slot their
--      own reward needed.
--
-- A correction to the init migration's comments while we are here: that file
-- says the ledger is append-only because it has no UPDATE or DELETE policy and
-- "an operation with no matching policy is refused". That is true of INSERT
-- (WITH CHECK) but not of UPDATE or DELETE, where no policy means a silent
-- zero-row result. Measured against this schema, `UPDATE "ledger_entry"` as
-- the application role returns `ERROR: permission denied for table
-- ledger_entry` — so what holds the ledger is the privilege system, because
-- only SELECT and INSERT are granted. The policies and the grants both matter;
-- the grant is the one doing this job. TRUNCATE is not subject to row-level
-- security at all, so a future blanket GRANT would undo this.
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- 0. The application role must really be unprivileged
--
-- The init migration created it only IF NOT EXISTS and never re-asserted the
-- attributes, so a role of the same name created in a provider's console —
-- which on Neon means membership of neon_superuser, and with it BYPASSRLS —
-- was accepted silently and every policy became decoration. Normalise what we
-- are allowed to normalise, then refuse to proceed if it is still privileged.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  BEGIN
    ALTER ROLE "gatchapom_app" NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  EXCEPTION WHEN insufficient_privilege THEN
    -- PostgreSQL 16+ only lets the role that created it, or a member with the
    -- ADMIN option, alter it. Fall through to the assertion below, which does
    -- not need any privilege.
    RAISE NOTICE 'Could not normalise gatchapom_app; verifying instead.';
  END;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'gatchapom_app' AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'Role gatchapom_app is a superuser or has BYPASSRLS, which skips every policy in this schema. Run: ALTER ROLE "gatchapom_app" NOSUPERUSER NOBYPASSRLS;';
  END IF;
END
$$;


-- ---------------------------------------------------------------------------
-- 1 and 5. The two identity functions
--
-- `nullif(..., '')` is the fix for the empty string: set_config(..., true) is
-- transaction-local, and after the transaction ends the placeholder reads back
-- as '' rather than NULL. `'' IS NOT NULL` is true, so the shared-read tables
-- treated a finished connection as a signed-in user.
--
-- The admin check is no longer SECURITY DEFINER. It never needed to be: it
-- reads only the caller's own row, which user_select_own already allows. As
-- written it was the documented escalation — a dollar-quoted body is resolved
-- at execution time and pg_temp is searched first, so
--   CREATE TEMP TABLE "user" (id text, role text);
--   INSERT INTO pg_temp."user" VALUES (current_setting('app.user_id'), 'ADMIN');
-- made the function return true. Verified against this schema: true before the
-- fix, false after. Both belts are applied — BEGIN ATOMIC parses the body at
-- definition time, and the reference is schema-qualified.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "app_current_user_id"() RETURNS text
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public
  BEGIN ATOMIC
    SELECT nullif(current_setting('app.user_id', true), '');
  END;

CREATE OR REPLACE FUNCTION "app_current_user_is_admin"() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public
  BEGIN ATOMIC
    SELECT EXISTS (
      SELECT 1 FROM public."user"
      WHERE id = nullif(current_setting('app.user_id', true), '')
        AND role = 'ADMIN'
    );
  END;

-- Execute is granted to PUBLIC by default for a new function. Policies on
-- other tables call both of these, so the application role is granted it back
-- explicitly.
REVOKE EXECUTE ON FUNCTION "app_current_user_id"() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "app_current_user_is_admin"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_current_user_id"() TO "gatchapom_app";
GRANT EXECUTE ON FUNCTION "app_current_user_is_admin"() TO "gatchapom_app";


-- ---------------------------------------------------------------------------
-- 2. A member cannot be born an admin
--
-- The role trigger was BEFORE UPDATE only, so it never saw an INSERT, and the
-- insert policy checked only the id. The row being absent is a reachable
-- state: not every page calls ensureUser.
--
-- The policy, rather than column-level grants, because it does not depend on
-- which columns the query happens to name.
-- ---------------------------------------------------------------------------

DROP POLICY "user_insert_self" ON "user";
CREATE POLICY "user_insert_self" ON "user" FOR INSERT
  WITH CHECK (id = "app_current_user_id"() AND role = 'MEMBER');

-- The immutability trigger had no role test, so it blocked every promotion and
-- demotion including the owner's — which, with the INSERT hole closed, left no
-- way to make an admin at all. It now applies to the application role only.
--
-- A name comparison and not pg_has_role: a superuser is an implicit member of
-- every role, so pg_has_role(current_user, 'gatchapom_app', 'member') is true
-- for the migrate role on a stock Postgres and the trigger went on blocking the
-- owner. Anyone connected as some other role — an operator, an admin tool — may
-- promote, which is the only route there is.
CREATE OR REPLACE FUNCTION "user_role_is_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
  AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role AND current_user = 'gatchapom_app' THEN
    RAISE EXCEPTION 'role is not self-assignable';
  END IF;
  RETURN NEW;
END
$$;


-- ---------------------------------------------------------------------------
-- 3. A session's identity is fixed once it exists
--
-- Table-wide UPDATE let the application role change focus_session.id, and
-- ledger_entry's foreign key cascades that change into rows it has no
-- privilege to touch. Only the three columns a completion or an abandonment
-- writes are granted now.
-- ---------------------------------------------------------------------------

REVOKE UPDATE ON "focus_session" FROM "gatchapom_app";
GRANT UPDATE (state, "ended_at", "completion_number") ON "focus_session" TO "gatchapom_app";


-- ---------------------------------------------------------------------------
-- 4. Only an admin may adjust a balance by hand
--
-- ADMIN_ADJUSTMENT is the one reason that needs no cause row and whose only
-- constraint on delta is that it is nonzero, so it was an unlimited mint for
-- anybody. The name was always the intent; now it is the rule.
-- ---------------------------------------------------------------------------

DROP POLICY "ledger_entry_insert_own" ON "ledger_entry";
CREATE POLICY "ledger_entry_insert_own" ON "ledger_entry" FOR INSERT
  WITH CHECK (
    "user_id" = "app_current_user_id"()
    AND (reason <> 'ADMIN_ADJUSTMENT' OR "app_current_user_is_admin"())
  );


-- ---------------------------------------------------------------------------
-- 6. A ledger row may only name a cause belonging to the same user
--
-- The composite key is what pack_opening_card already does and ledger_entry
-- did not. Without it, an insert naming someone else's session passed the
-- policy — the row's own user_id was the attacker's — while the foreign key
-- validated against the real table, because referential integrity checks
-- bypass row-level security. The one-row-per-session unique index is global,
-- so that row consumed the victim's reward slot for good.
--
-- Added beside the single-column keys rather than replacing them, so the
-- schema Prisma generates still matches, with the same ON DELETE as the key
-- they sit next to.
-- ---------------------------------------------------------------------------

ALTER TABLE "focus_session"
  ADD CONSTRAINT "focus_session_id_user_id_key" UNIQUE (id, "user_id");

ALTER TABLE "ledger_entry"
  ADD CONSTRAINT "ledger_entry_session_user_fk"
  FOREIGN KEY ("focus_session_id", "user_id")
  REFERENCES "focus_session" (id, "user_id")
  ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE "ledger_entry"
  ADD CONSTRAINT "ledger_entry_opening_user_fk"
  FOREIGN KEY ("pack_opening_id", "user_id")
  REFERENCES "pack_opening" (id, "user_id")
  ON UPDATE CASCADE ON DELETE RESTRICT;
