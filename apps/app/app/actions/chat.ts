"use server";

import { auth } from "@repo/auth/server";
import { ChatError, deleteMessage, postMessage } from "@repo/database/chat";
import { withUser } from "@repo/database/scoped";
import { revalidatePath } from "next/cache";

/**
 * Note what these do not take: a user id, an author name, or a timestamp. The
 * identity is Clerk's, read here; the clock is the database's default.
 *
 * `stickerId` is the one thing a caller can name that belongs to the catalogue,
 * and sending one the sender does not own is refused twice over — once here
 * with a sentence, and once by a composite foreign key onto `user_sticker`,
 * which is the one that cannot be forgotten.
 */

type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

async function asCurrentUser<T>(
  run: (userId: string) => Promise<T>
): Promise<Result<T>> {
  const { userId } = await auth();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
  }

  try {
    return { ok: true, data: await run(userId) };
  } catch (error) {
    if (error instanceof ChatError) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
}

export async function sendMessage(
  roomSlug: string,
  input: { body?: string; stickerId?: string }
) {
  const result = await asCurrentUser(async (userId) => {
    const posted = await withUser(userId, (tx) =>
      postMessage(tx, userId, {
        roomSlug,
        body: input.body,
        stickerId: input.stickerId,
      })
    );

    return { id: posted.id };
  });

  revalidatePath(`/rooms/${roomSlug}`);
  return result;
}

export async function removeMessage(roomSlug: string, messageId: string) {
  const result = await asCurrentUser((userId) =>
    withUser(userId, (tx) => deleteMessage(tx, userId, messageId))
  );

  revalidatePath(`/rooms/${roomSlug}`);
  return result;
}
