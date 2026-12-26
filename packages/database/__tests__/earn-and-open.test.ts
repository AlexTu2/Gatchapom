/**
 * Phase 3's gate, minus the browser.
 *
 * The plan asks for a Playwright "earn, then open a pack" test on the beta URL,
 * which needs a Neon database, a Clerk application and a deployed app — none of
 * which exist yet. What does not need any of those is the sequence itself, run
 * against the seeded catalogue as the unprivileged role, through the same
 * functions the server actions call and the same reads the pages do.
 *
 * So this is the gate's logic with the browser left out, and it says so rather
 * than claiming to be the gate. What it does not cover is everything the browser
 * would: that the pages render, that the buttons are wired to these actions, and
 * that Clerk's identity reaches `withUser`.
 */

import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { completeFocusSession, openPacks, startFocusSession } from "../economy";
import type { PrismaClient } from "../generated/client";
import {
  adminUrl,
  appClient,
  grantAppLogin,
  revokeAppLogin,
  withUser,
} from "./helpers/app-client";

let admin: Client;
let prisma: PrismaClient;

const USER = `user_gate_${randomUUID()}`;
const PACK_CODE = `gate_${randomUUID().slice(0, 8)}`;

let packId: string;

// Hoisted: biome objects to compiling a pattern inside an assertion.
const SEEDED_STICKER_NAME = /^Sticker /;

beforeAll(async () => {
  admin = new Client({ connectionString: adminUrl() });
  await admin.connect();
  prisma = appClient(await grantAppLogin(admin));

  await admin.query(
    `INSERT INTO "user" (id, role, updated_at) VALUES ($1, 'MEMBER', now())`,
    [USER]
  );

  // The same shape prisma/seed.ts writes: priced so four sessions pay for one
  // pack, with weights that make a single draw overwhelmingly the common one.
  packId = randomUUID();
  await admin.query(
    `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
     VALUES ($1, $2, 'Starter pack', 40, 1, now())`,
    [packId, PACK_CODE]
  );

  for (const [index, weight] of [50, 30, 14, 5, 1].entries()) {
    await admin.query(
      `INSERT INTO "sticker" (id, pack_id, code, name, rarity, weight, image_key, updated_at)
       VALUES ($1, $2, $3, $4, 'COMMON', $5, $6, now())`,
      [
        randomUUID(),
        packId,
        `${PACK_CODE}_${index}`,
        `Sticker ${index}`,
        weight,
        `stickers/${PACK_CODE}_${index}.svg`,
      ]
    );
  }
});

afterAll(async () => {
  await prisma?.$disconnect();

  if (admin) {
    await admin.query(`DELETE FROM "user" WHERE id = $1`, [USER]);
    await admin.query(`DELETE FROM "sticker" WHERE pack_id = $1`, [packId]);
    await admin.query(`DELETE FROM "pack" WHERE id = $1`, [packId]);
    await revokeAppLogin(admin);
    await admin.end();
  }
});

it("earns from four sessions, then opens a pack with what they paid", async () => {
  // --- earn ---------------------------------------------------------------
  // Four 25-minute sessions: 10 each, and 50 on the fourth. The clock is wound
  // back over the privileged connection, which the application cannot do — if
  // it could, that would be v1's dev switch back again.
  for (let index = 0; index < 4; index++) {
    const session = await withUser(prisma, USER, (tx) =>
      startFocusSession(tx, USER, 25)
    );

    await admin.query(
      `UPDATE "focus_session" SET earns_at = now() - interval '1 second' WHERE id = $1`,
      [session.id]
    );

    const paid = await withUser(prisma, USER, (tx) =>
      completeFocusSession(tx, USER, session.id)
    );

    expect(paid.completionNumber).toBe(index + 1);
    expect(paid.reward).toBe(10);
    expect(paid.bonus).toBe(index === 3 ? 50 : 0);
  }

  // --- the balance the store would show ------------------------------------
  // Read the way the pages read it: summed from the ledger, never stored.
  const balance = await withUser(prisma, USER, async (tx) => {
    const [row] = await tx.$queryRaw<{ balance: bigint | null }[]>`
      SELECT sum(delta)::bigint AS balance FROM "ledger_entry" WHERE user_id = ${USER}
    `;
    return Number(row?.balance ?? 0);
  });

  expect(balance).toBe(90);

  // --- what the store page lists -------------------------------------------
  const listed = await withUser(prisma, USER, (tx) =>
    tx.pack.findMany({
      where: { active: true, id: packId },
      select: {
        id: true,
        priceCoins: true,
        cardCount: true,
        stickers: {
          where: { active: true },
          select: { id: true, name: true, rarity: true, weight: true },
        },
      },
    })
  );

  expect(listed).toHaveLength(1);
  expect(listed[0].stickers).toHaveLength(5);
  expect(listed[0].priceCoins).toBe(40);

  // --- open -----------------------------------------------------------------
  const opened = await withUser(prisma, USER, (tx) =>
    openPacks(tx, USER, packId, 2)
  );

  expect(opened.spent).toBe(80);
  expect(opened.balance).toBe(10);
  expect(opened.drawn).toHaveLength(2);

  for (const card of opened.drawn) {
    expect(card.name).toMatch(SEEDED_STICKER_NAME);
  }

  // --- what the collection page lists ----------------------------------------
  const collection = await withUser(prisma, USER, (tx) =>
    tx.userSticker.findMany({
      orderBy: [{ count: "desc" }, { firstOwnedAt: "asc" }],
      select: {
        count: true,
        sticker: { select: { id: true, name: true } },
      },
    })
  );

  const owned = collection.reduce((sum, row) => sum + row.count, 0);
  expect(owned).toBe(2);

  // Every card the server says it drew is in the collection it says it wrote.
  const ids = new Set(collection.map((row) => row.sticker.id));
  for (const card of opened.drawn) {
    expect(ids.has(card.stickerId)).toBe(true);
  }

  // And both are recorded as drawn, so an opening can be audited afterwards.
  const { rows: cards } = await admin.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM "pack_opening_card" WHERE user_id = $1`,
    [USER]
  );
  expect(cards[0].count).toBe("2");
});
