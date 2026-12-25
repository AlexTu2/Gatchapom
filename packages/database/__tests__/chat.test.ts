/**
 * Chat, and the half of Phase 4's gate that needs no browser.
 *
 * The gate asks for a two-browser test showing a sent sticker in the second
 * browser and rejecting an unowned one. The second half is a property of the
 * database and is tested here as the unprivileged role; the first half is a
 * property of two browsers and is not. What this covers of it is that a
 * message written by one user is visible to another — the one place in this
 * schema where a read policy is not own-rows-only.
 */

import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChatError, deleteMessage, postMessage, readRoom } from "../chat";
import type { PrismaClient } from "../generated/client";
import {
  adminUrl,
  appClient,
  grantAppLogin,
  revokeAppLogin,
  withUser,
} from "./helpers/app-client";

// Hoisted: biome objects to compiling a pattern inside an assertion.
const NOT_OWNED_ERROR = /only send a sticker you own/i;
const EMPTY_ERROR = /Say something or send a sticker/i;
const TOO_LONG_ERROR = /at most 500 characters/i;
const NO_SUCH_ROOM_ERROR = /No such room/i;
const NO_SUCH_MESSAGE_ERROR = /No such message of yours/i;
const OWNERSHIP_CONSTRAINT_ERROR = /message_sticker_is_owned_fk/i;

let admin: Client;
let prisma: PrismaClient;

const SENDER = `user_send_${randomUUID()}`;
const READER = `user_read_${randomUUID()}`;
const ROOM = `room_${randomUUID().slice(0, 8)}`;

let ownedSticker: string;
let unownedSticker: string;
let packId: string;

beforeAll(async () => {
  admin = new Client({ connectionString: adminUrl() });
  await admin.connect();
  prisma = appClient(await grantAppLogin(admin));

  await admin.query(
    `INSERT INTO "user" (id, role, display_name, updated_at)
     VALUES ($1, 'MEMBER', 'Ada', now()), ($2, 'MEMBER', 'Bob', now())`,
    [SENDER, READER]
  );

  await admin.query(`INSERT INTO "room" (id, slug, name) VALUES ($1, $2, $3)`, [
    randomUUID(),
    ROOM,
    "Test room",
  ]);

  packId = randomUUID();
  await admin.query(
    `INSERT INTO "pack" (id, code, name, price_coins, card_count, updated_at)
     VALUES ($1, $2, 'Chat pack', 10, 1, now())`,
    [packId, `chat_${packId.slice(0, 8)}`]
  );

  ownedSticker = randomUUID();
  unownedSticker = randomUUID();
  for (const id of [ownedSticker, unownedSticker]) {
    await admin.query(
      `INSERT INTO "sticker" (id, pack_id, code, name, rarity, weight, image_key, updated_at)
       VALUES ($1, $2, $3, $4, 'COMMON', 1, $5, now())`,
      [
        id,
        packId,
        `chat_${id.slice(0, 8)}`,
        `Chat ${id.slice(0, 4)}`,
        `s/${id}.svg`,
      ]
    );
  }

  // The sender owns one of the two. Both are in the catalogue and both are
  // readable to everybody, which is exactly why owning one has to be checked.
  await admin.query(
    `INSERT INTO "user_sticker" (user_id, sticker_id, count) VALUES ($1, $2, 1)`,
    [SENDER, ownedSticker]
  );
});

afterAll(async () => {
  await prisma?.$disconnect();

  if (admin) {
    // Messages first and by hand. message_sticker_is_owned_fk is RESTRICT onto
    // user_sticker, which itself cascades from "user", so deleting the users
    // alone can fail depending on which cascade Postgres runs first.
    await admin.query(`DELETE FROM "message" WHERE user_id = ANY($1)`, [
      [SENDER, READER],
    ]);
    await admin.query(`DELETE FROM "user" WHERE id = ANY($1)`, [
      [SENDER, READER],
    ]);
    await admin.query(`DELETE FROM "room" WHERE slug = $1`, [ROOM]);
    await admin.query(`DELETE FROM "sticker" WHERE pack_id = $1`, [packId]);
    await admin.query(`DELETE FROM "pack" WHERE id = $1`, [packId]);
    await revokeAppLogin(admin);
    await admin.end();
  }
});

describe("sending", () => {
  it("accepts a message with something in it", async () => {
    const posted = await withUser(prisma, SENDER, (tx) =>
      postMessage(tx, SENDER, { roomSlug: ROOM, body: "  hello  " })
    );

    expect(posted.id).toBeTruthy();

    const { rows } = await admin.query<{ body: string }>(
      `SELECT body FROM "message" WHERE id = $1`,
      [posted.id]
    );
    // Trimmed, because the constraint refuses whitespace alone and the UI
    // should not have to.
    expect(rows[0].body).toBe("hello");
  });

  it("refuses an empty one and an overlong one", async () => {
    for (const body of ["", "   ", undefined]) {
      await expect(
        withUser(prisma, SENDER, (tx) =>
          postMessage(tx, SENDER, { roomSlug: ROOM, body })
        )
      ).rejects.toThrow(EMPTY_ERROR);
    }

    await expect(
      withUser(prisma, SENDER, (tx) =>
        postMessage(tx, SENDER, { roomSlug: ROOM, body: "x".repeat(501) })
      )
    ).rejects.toThrow(TOO_LONG_ERROR);
  });

  it("refuses a room that does not exist", async () => {
    await expect(
      withUser(prisma, SENDER, (tx) =>
        postMessage(tx, SENDER, { roomSlug: "nowhere", body: "hello" })
      )
    ).rejects.toThrow(NO_SUCH_ROOM_ERROR);
  });
});

describe("a sticker has to be one the sender owns", () => {
  it("accepts one that is owned", async () => {
    const posted = await withUser(prisma, SENDER, (tx) =>
      postMessage(tx, SENDER, { roomSlug: ROOM, stickerId: ownedSticker })
    );

    const { rows } = await admin.query<{
      sticker_id: string;
      body: string | null;
    }>(`SELECT sticker_id, body FROM "message" WHERE id = $1`, [posted.id]);

    // One or the other, never both — which is what the CHECK constraint says.
    expect(rows[0]).toEqual({ sticker_id: ownedSticker, body: null });
  });

  it("refuses one that is not", async () => {
    await expect(
      withUser(prisma, SENDER, (tx) =>
        postMessage(tx, SENDER, { roomSlug: ROOM, stickerId: unownedSticker })
      )
    ).rejects.toThrow(NOT_OWNED_ERROR);
  });

  it("refuses it at the database too, not only in the check above", async () => {
    // The point of the migration. Bypassing postMessage entirely and writing
    // the row directly as the application role still fails, so the rule does
    // not depend on a future caller remembering to ask.
    await expect(
      withUser(prisma, SENDER, async (tx) => {
        const room = await tx.room.findUniqueOrThrow({
          where: { slug: ROOM },
          select: { id: true },
        });

        return tx.message.create({
          data: {
            roomId: room.id,
            userId: SENDER,
            stickerId: unownedSticker,
          },
        });
      })
    ).rejects.toThrow(OWNERSHIP_CONSTRAINT_ERROR);
  });

  it("refuses a sticker owned by somebody else", async () => {
    // READER owns nothing, so SENDER's sticker is not theirs to send either.
    await expect(
      withUser(prisma, READER, (tx) =>
        postMessage(tx, READER, { roomSlug: ROOM, stickerId: ownedSticker })
      )
    ).rejects.toThrow(NOT_OWNED_ERROR);
  });
});

describe("reading is shared, writing is not", () => {
  it("shows one user's messages to another", async () => {
    // Half of the gate's two-browser test, with one process instead of two
    // browsers: what the second user can see is a property of the policy.
    const { room, messages } = await withUser(prisma, READER, (tx) =>
      readRoom(tx, ROOM)
    );

    expect(room.slug).toBe(ROOM);

    const fromSender = messages.filter((message) => message.userId === SENDER);
    expect(fromSender.length).toBeGreaterThan(0);

    // Including the sticker one, joined through to the catalogue.
    const withSticker = fromSender.find((message) => message.sticker !== null);
    expect(withSticker?.sticker?.id).toBe(ownedSticker);

    // And the author's name, which is the field this assertion was missing
    // when readRoom joined `user` for it: user_select_own hides every account
    // row but the reader's, so that join returned null for exactly the
    // messages a room exists to show, and the page dereferenced it.
    expect(fromSender.every((message) => message.authorName === "Ada")).toBe(
      true
    );
  });

  it("returns them oldest first, so a page can append", async () => {
    const { messages } = await withUser(prisma, READER, (tx) =>
      readRoom(tx, ROOM)
    );

    const times = messages.map((message) => message.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("lets a sender delete their own message", async () => {
    const posted = await withUser(prisma, SENDER, (tx) =>
      postMessage(tx, SENDER, { roomSlug: ROOM, body: "a regrettable one" })
    );

    await withUser(prisma, SENDER, (tx) =>
      deleteMessage(tx, SENDER, posted.id)
    );

    const { rows } = await admin.query(
      `SELECT 1 FROM "message" WHERE id = $1`,
      [posted.id]
    );
    expect(rows).toHaveLength(0);
  });

  it("refuses to delete somebody else's", async () => {
    const posted = await withUser(prisma, SENDER, (tx) =>
      postMessage(tx, SENDER, { roomSlug: ROOM, body: "not yours to remove" })
    );

    await expect(
      withUser(prisma, READER, (tx) => deleteMessage(tx, READER, posted.id))
    ).rejects.toThrow(ChatError);
    await expect(
      withUser(prisma, READER, (tx) => deleteMessage(tx, READER, posted.id))
    ).rejects.toThrow(NO_SUCH_MESSAGE_ERROR);

    const { rows } = await admin.query(
      `SELECT 1 FROM "message" WHERE id = $1`,
      [posted.id]
    );
    expect(rows).toHaveLength(1);
  });
});
