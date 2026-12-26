-- Packs carry a theme, stickers can carry a sound, and a user wears a pack.
--
-- v1 was one thing: 100Devs stickers, Leon's sound bites, a music player and a
-- currency called Micro Leons. v2 shipped without any of it. This brings it
-- back as a *theme* that belongs to a pack, so the next set of stickers can
-- bring a different one without this one having to be torn out first.
--
-- Additive only: three nullable-or-defaulted columns, no data rewritten. It is
-- safe to apply before the code that reads them is deployed, and it has to be,
-- because every signed-in page selects from "user".

-- A key into the themes the app defines in code, not a foreign key. The format
-- check is the same shape as the one on pack codes; an unknown key is not an
-- error here, the app falls back to "plain" for it.
ALTER TABLE "pack" ADD COLUMN "theme" TEXT NOT NULL DEFAULT 'plain';

ALTER TABLE "pack"
  ADD CONSTRAINT "pack_theme_format"
  CHECK ("theme" ~ '^[a-z0-9_]{2,40}$');

-- A path, like image_key. Most stickers have none.
ALTER TABLE "sticker" ADD COLUMN "sound_key" TEXT;

-- Presentation only. Which pack's theme the app wears for this user; NULL is
-- the plain theme. Deleting a pack must not delete or block its wearers.
ALTER TABLE "user" ADD COLUMN "current_pack_id" TEXT;

ALTER TABLE "user"
  ADD CONSTRAINT "user_current_pack_id_fkey"
  FOREIGN KEY ("current_pack_id") REFERENCES "pack"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- The UPDATE grant on "user" is per column, so a new preference is invisible
-- to the application until it is named here. Nothing that decides a payout is
-- in this list, and this does not add one: a pack id here buys nothing.
GRANT UPDATE ("current_pack_id") ON "user" TO "gatchapom_app";
