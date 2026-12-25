/**
 * The starter catalogue.
 *
 * Run as the migrate role, not the application: `pack` and `sticker` are
 * admin-write, and `gatchapom_app` is deliberately not an admin. So this is a
 * deployment step rather than something the app does on boot.
 *
 * Idempotent by `code`, which is why every model in this schema has one. Run it
 * twice and the second run changes nothing.
 *
 * The art is original placeholder art and the currency has a neutral name.
 * v1's stickers were contributed by the community, its sound bites and music
 * belong to the people who made them, and none of that has been licensed for
 * v2 — so none of it ships here. `imageKey` is a storage key and not a URL,
 * because where the bytes live is a deployment detail; nothing reads it yet.
 */

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Rarity } from "../generated/client";

const PACK = {
  code: "starter",
  name: "Starter pack",
  /** Four 25-minute sessions, or roughly two and a half hours of focus. */
  priceCoins: 40,
  cardCount: 1,
};

/**
 * Weights are relative within the pack, so these read as 50 / 30 / 14 / 5 / 1
 * out of 100 draws. v1 had no rarity axis at all — every sticker in a pack was
 * equally likely — so there is no legacy distribution to preserve.
 */
const STICKERS: {
  suffix: string;
  name: string;
  rarity: Rarity;
  weight: number;
}[] = [
  { suffix: "pebble", name: "Pebble", rarity: "COMMON", weight: 50 },
  { suffix: "fern", name: "Fern", rarity: "UNCOMMON", weight: 30 },
  { suffix: "lantern", name: "Lantern", rarity: "RARE", weight: 14 },
  { suffix: "comet", name: "Comet", rarity: "EPIC", weight: 5 },
  { suffix: "aurora", name: "Aurora", rarity: "LEGENDARY", weight: 1 },
];

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("DATABASE_URL must point at the database to seed.");
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });

  try {
    const pack = await prisma.pack.upsert({
      where: { code: PACK.code },
      create: PACK,
      update: {
        name: PACK.name,
        priceCoins: PACK.priceCoins,
        cardCount: PACK.cardCount,
        active: true,
      },
      select: { id: true },
    });

    for (const sticker of STICKERS) {
      const code = `${PACK.code}_${sticker.suffix}`;

      await prisma.sticker.upsert({
        where: { code },
        create: {
          packId: pack.id,
          code,
          name: sticker.name,
          rarity: sticker.rarity,
          weight: sticker.weight,
          imageKey: `stickers/${code}.svg`,
        },
        update: {
          name: sticker.name,
          rarity: sticker.rarity,
          weight: sticker.weight,
          active: true,
        },
      });
    }

    // Phase 4 needs somewhere to talk; the policies for it already exist.
    await prisma.room.upsert({
      where: { slug: "commons" },
      create: { slug: "commons", name: "The commons" },
      update: { name: "The commons" },
    });

    process.stdout.write(
      `Seeded pack "${PACK.code}" with ${STICKERS.length} stickers and one room.\n`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.exitCode = 1;
  process.stderr.write(`${String(error)}\n`);
});
