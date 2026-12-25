-- ---------------------------------------------------------------------------
-- Chat rules
--
-- schema.prisma says of Message: "A sticker may be attached, and the server
-- checks the sender owns it — v1 would have let anyone send any sticker id."
-- Phase 4's gate asks for a test that an unowned sticker is rejected, and
-- leaving that to a check inside a server action would make it exactly the kind
-- of claim this project keeps finding to be false. message_insert_own
-- constrains only user_id, so as it stood any member could attach any sticker
-- in the catalogue, including one nobody has ever drawn.
--
-- A composite foreign key makes it structural. The columns are in the order of
-- user_sticker's primary key so no new unique index is needed, and a foreign key
-- with a NULL in it is satisfied by default (MATCH SIMPLE), which is what keeps
-- a text-only message legal.
--
-- Referential integrity checks bypass row-level security, which here is the
-- behaviour wanted rather than the hazard it was in the ledger: the check sees
-- the real user_sticker table, so a sender cannot pass it by being unable to
-- read the row.
-- ---------------------------------------------------------------------------

ALTER TABLE "message"
  ADD CONSTRAINT "message_sticker_is_owned_fk"
  FOREIGN KEY ("user_id", "sticker_id")
  REFERENCES "user_sticker" ("user_id", "sticker_id")
  ON UPDATE CASCADE ON DELETE RESTRICT;

-- A message has to say something. Without this, an empty row is a legal
-- message, and the UI would have to pretend otherwise.
ALTER TABLE "message"
  ADD CONSTRAINT "message_says_something"
  CHECK (
    ("sticker_id" IS NOT NULL AND body IS NULL)
 OR (body IS NOT NULL AND btrim(body) <> '' AND length(body) <= 500)
  );
