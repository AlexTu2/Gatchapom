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
 * Two things are seeded. The starter pack is v2's own: five stickers with no
 * art, on the plain theme. The 100Devs packs are v1's catalogue — the Twitch
 * and Discord stickers, with the eight that play one of Leon's sound bites —
 * read from `catalogue/100devs.json`, which is the metadata only. The images
 * and sounds are files in `apps/app/public/packs/100devs`.
 *
 * v1's art, sound bites, music and the name "Micro Leons" came from the 100Devs
 * community, Leon Noel and ChrisPNugget. v2 first shipped without them because
 * none of it was licensed; Alex decided on 2026-12-26 to bring them over as
 * they were in v1, which was already serving them publicly.
 */

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Rarity } from "../generated/client";
import hundredDevs from "./catalogue/100devs.json" with { type: "json" };

/** Where the app serves a themed pack's files from, relative to its root. */
const HUNDRED_DEVS_ROOT = "packs/100devs";

/**
 * The same price as the starter pack, not v1's 100. v1 handed every new account
 * 1000 Micro Leons and paid a flat 10 a session; v2 gives nothing at sign-up
 * and pays by the minute, so 100 here would be ten sessions a sticker for a
 * catalogue of 113.
 */
const HUNDRED_DEVS_PRICE = 40;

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

    // v1 had no rarity: every sticker in a pack was equally likely. Kept that
    // way, so every one is COMMON at weight 1 and the published odds are flat.
    let carriedOver = 0;

    for (const source of hundredDevs.packs) {
      const themed = await prisma.pack.upsert({
        where: { code: source.code },
        create: {
          code: source.code,
          name: source.name,
          priceCoins: HUNDRED_DEVS_PRICE,
          cardCount: 1,
          theme: hundredDevs.theme,
        },
        update: { name: source.name, theme: hundredDevs.theme, active: true },
        select: { id: true },
      });

      for (const sticker of source.stickers) {
        // `code` is v1's file name, which is what a v1 collection was keyed by.
        const art = {
          imageKey: `${HUNDRED_DEVS_ROOT}/stickers/${sticker.code}`,
          soundKey: sticker.sound
            ? `${HUNDRED_DEVS_ROOT}/sounds/${sticker.sound}.ogg`
            : null,
        };

        await prisma.sticker.upsert({
          where: { code: sticker.code },
          create: {
            packId: themed.id,
            code: sticker.code,
            name: sticker.name,
            rarity: "COMMON",
            weight: 1,
            ...art,
          },
          update: { name: sticker.name, active: true, ...art },
        });
        carriedOver += 1;
      }
    }

    // Phase 4 needs somewhere to talk; the policies for it already exist.
    await prisma.room.upsert({
      where: { slug: "commons" },
      create: { slug: "commons", name: "The commons" },
      update: { name: "The commons" },
    });

    process.stdout.write(
      `Seeded pack "${PACK.code}" with ${STICKERS.length} stickers, ${hundredDevs.packs.length} 100Devs packs with ${carriedOver}, and one room.\n`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.exitCode = 1;
  process.stderr.write(`${String(error)}\n`);
});
