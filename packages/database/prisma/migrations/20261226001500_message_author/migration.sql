-- ---------------------------------------------------------------------------
-- A message carries its author's name
--
-- A bug, found by rendering nothing and then asking the test what it had been
-- asserting. readRoom joined `user` for the display name, and `user_select_own`
-- hides every row but the reader's — so Prisma returned `user: null` for
-- everybody else's messages and the page dereferenced it. Phase 4's gate is a
-- two-browser test, which is exactly the case that would have crashed. The chat
-- test passed because it never read the field.
--
-- Denormalised, like pack_opening_card.user_id and for the same reason: a
-- policy that is a column comparison needs no subquery and no wider read. It is
-- also the better answer for chat regardless — the name shown is the name the
-- author had when they said it, not whatever they are called now.
--
-- Nullable, because the author may have no name set. A sender cannot write
-- somebody else's name into their own row, since message_insert_own still pins
-- user_id to the identity, and the name here is read from the author's own row
-- by the one connection that can read it.
-- ---------------------------------------------------------------------------

ALTER TABLE "message" ADD COLUMN "author_name" TEXT;

ALTER TABLE "message"
  ADD CONSTRAINT "message_author_name_length"
  CHECK ("author_name" IS NULL OR length("author_name") <= 200);
