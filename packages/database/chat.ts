import type { Transaction } from "./identity";

/**
 * Chat, with the same rule as the economy: the caller says what it wants, the
 * server decides whether it may have it.
 *
 * The one thing worth saying twice is the sticker. v1 would have accepted any
 * sticker id from the browser, so anyone could have sent anything in the
 * catalogue. Here an attached sticker has to be one the sender owns, and that
 * is a composite foreign key onto `user_sticker` rather than a check in this
 * file — see 20261225230000_chat_rules. What this file adds is a readable
 * error instead of a constraint violation.
 */

export const CHAT = {
  /** Matches the CHECK constraint; the database is the one that enforces it. */
  maxBodyLength: 500,
  /** One page of history. Rooms are not archives. */
  pageSize: 100,
} as const;

export type ChatErrorCode =
  | "ROOM_NOT_FOUND"
  | "MESSAGE_IS_EMPTY"
  | "MESSAGE_TOO_LONG"
  | "STICKER_NOT_OWNED"
  | "MESSAGE_NOT_FOUND";

export class ChatError extends Error {
  readonly code: ChatErrorCode;

  constructor(code: ChatErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "ChatError";
  }
}

export async function postMessage(
  tx: Transaction,
  userId: string,
  input: { roomSlug: string; body?: string; stickerId?: string }
) {
  const room = await tx.room.findUnique({
    where: { slug: input.roomSlug },
    select: { id: true },
  });

  if (!room) {
    throw new ChatError("ROOM_NOT_FOUND", "No such room.");
  }

  const body = input.body?.trim() ?? "";
  const hasBody = body.length > 0;

  if (!(hasBody || input.stickerId)) {
    throw new ChatError("MESSAGE_IS_EMPTY", "Say something or send a sticker.");
  }

  if (body.length > CHAT.maxBodyLength) {
    throw new ChatError(
      "MESSAGE_TOO_LONG",
      `A message is at most ${CHAT.maxBodyLength} characters.`
    );
  }

  if (input.stickerId) {
    // The foreign key would refuse this anyway. Asking first turns a constraint
    // violation into a sentence, and the test that an unowned sticker is
    // refused asserts against the constraint, not against this.
    const owned = await tx.userSticker.findUnique({
      where: {
        userId_stickerId: { userId, stickerId: input.stickerId },
      },
      select: { stickerId: true },
    });

    if (!owned) {
      throw new ChatError(
        "STICKER_NOT_OWNED",
        "You can only send a sticker you own."
      );
    }
  }

  // `author_name` is not written here and is not grantable to this connection:
  // `message_author_name_is_the_author`, a BEFORE INSERT trigger, copies it
  // from the author's own row. It used to be set from a lookup right here,
  // which the migration called unforgeable — and that was true of this
  // function and not of the privilege, so a message could be signed with
  // anyone's name. See 20261226030000_derive_the_economy.
  // A sticker message carries no body, which is what the CHECK constraint says
  // too — one or the other, so the UI never has to guess which to render.
  return tx.message.create({
    data: {
      roomId: room.id,
      userId,
      body: input.stickerId ? null : body,
      stickerId: input.stickerId ?? null,
    },
    select: { id: true, createdAt: true },
  });
}

export async function deleteMessage(
  tx: Transaction,
  userId: string,
  messageId: string
) {
  // Scoped by userId as well as id so that someone else's message reads as
  // absent rather than as forbidden, which is also what the policy would do.
  const message = await tx.message.findFirst({
    where: { id: messageId, userId },
    select: { id: true },
  });

  if (!message) {
    throw new ChatError("MESSAGE_NOT_FOUND", "No such message of yours.");
  }

  await tx.message.delete({ where: { id: messageId } });

  return { id: messageId };
}

/**
 * Reads are shared: everyone in a room sees everyone's messages, which is the
 * one place in this schema where a policy is not own-rows-only. An identity is
 * still required.
 */
export async function readRoom(
  tx: Transaction,
  roomSlug: string,
  limit: number = CHAT.pageSize
) {
  const room = await tx.room.findUnique({
    where: { slug: roomSlug },
    select: { id: true, name: true, slug: true },
  });

  if (!room) {
    throw new ChatError("ROOM_NOT_FOUND", "No such room.");
  }

  const messages = await tx.message.findMany({
    where: { roomId: room.id },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      body: true,
      createdAt: true,
      userId: true,
      // Not a join onto `user`: that returns null for everybody but the reader,
      // because user_select_own is own-rows-only and a room exists to show
      // other people's messages.
      authorName: true,
      sticker: {
        select: { id: true, imageKey: true, name: true, rarity: true },
      },
    },
  });

  return { room, messages: messages.reverse() };
}
