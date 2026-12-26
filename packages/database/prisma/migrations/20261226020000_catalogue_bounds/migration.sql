-- Bound what an admin may put in the catalogue.
--
-- `pack_card_count_positive` let an admin create a pack of any size, and
-- `openPacks` draws cardCount cards for each of up to ten packs. The write
-- path is batched now, so the old failure mode (a transaction past Prisma's
-- five-second budget, surfacing as P2028) no longer scales with this number —
-- but an unbounded card count is still a way to make one purchase do unbounded
-- work, and nothing in the product wants a thousand-card pack.
--
-- Ten is the same ceiling as the packs-per-purchase limit, for no deeper
-- reason than that one number is easier to remember than two.

ALTER TABLE "pack" DROP CONSTRAINT IF EXISTS "pack_card_count_positive";

ALTER TABLE "pack"
  ADD CONSTRAINT "pack_card_count_bounded"
  CHECK ("card_count" BETWEEN 1 AND 10);

-- There was no price constraint at all. A price of zero made the store's
-- "how many can I afford" arithmetic divide by zero; the client handles that
-- now, and this stops the row existing in the first place.
ALTER TABLE "pack"
  ADD CONSTRAINT "pack_price_coins_positive"
  CHECK ("price_coins" > 0);
