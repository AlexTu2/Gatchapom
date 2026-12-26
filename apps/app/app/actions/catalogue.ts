"use server";

import { withUser } from "@repo/database/scoped";
import { log } from "@repo/observability/log";
import { revalidatePath } from "next/cache";
import { isAdmin, requireUser } from "@/app/lib/current-user";

/**
 * The catalogue, which only an admin may write.
 *
 * v1 showed "Upload Stickers" to every signed-in user. Here the `pack` and
 * `sticker` tables carry admin-only write policies, so this action is refused
 * by the database for a member whatever this file does. The admin check below
 * is for the error message, and the route being admin-only is for not showing
 * somebody a button that cannot work.
 *
 * What this does NOT do is accept image bytes. `imageKey` is a storage key and
 * no object storage is wired up, so a pack created here has rows and no
 * pictures. That is stated rather than faked.
 */

type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

const NOT_ADMIN: Result<never> = {
  ok: false,
  code: "FORBIDDEN",
  message: "Only an admin may write the catalogue.",
};

/**
 * Turns a refused write into a sentence.
 *
 * It deliberately does not forward `error.message`. A policy refusal reads
 * `new row violates row-level security policy for table "pack"`, which names
 * the mechanism and the table to whoever provoked it, and a duplicate code
 * arrives as a Prisma dump. Neither belongs on screen.
 */
function refusal(error: unknown, subject: string): Result<never> {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;

  if (code === "P2002") {
    return {
      ok: false,
      code: "DUPLICATE_CODE",
      message: `That ${subject} code is already taken.`,
    };
  }

  // Logged rather than shown: the reader cannot act on it and an attacker
  // should not learn from it.
  log.error(`catalogue write refused (${subject})`, { error });

  return {
    ok: false,
    code: "REFUSED",
    message: `The database refused that ${subject}.`,
  };
}

const RARITIES = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"] as const;

type Rarity = (typeof RARITIES)[number];

const PACK_CODE = /^[a-z0-9_]{2,40}$/;
const MAX_CARDS_PER_PACK = 10;

export async function createPack(input: {
  code: string;
  name: string;
  priceCoins: number;
  cardCount: number;
}): Promise<Result<{ id: string }>> {
  const userId = await requireUser();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
  }

  if (!(await isAdmin())) {
    return NOT_ADMIN;
  }

  const code = input.code.trim();

  if (!PACK_CODE.test(code)) {
    return {
      ok: false,
      code: "BAD_CODE",
      message: "A code is 2–40 characters of a–z, 0–9 and underscore.",
    };
  }

  // The same bounds as `pack_price_coins_positive` and
  // `pack_card_count_bounded`, so the form can say what is wrong before the
  // database says it less kindly.
  if (
    !(
      Number.isInteger(input.priceCoins) &&
      input.priceCoins > 0 &&
      Number.isInteger(input.cardCount) &&
      input.cardCount >= 1 &&
      input.cardCount <= MAX_CARDS_PER_PACK
    )
  ) {
    return {
      ok: false,
      code: "BAD_NUMBERS",
      message: `Price must be above zero and card count from 1 to ${MAX_CARDS_PER_PACK}.`,
    };
  }

  try {
    const pack = await withUser(userId, (tx) =>
      tx.pack.create({
        data: {
          code,
          name: input.name.trim(),
          priceCoins: input.priceCoins,
          cardCount: input.cardCount,
        },
        select: { id: true },
      })
    );

    revalidatePath("/admin/catalogue");
    revalidatePath("/store");
    return { ok: true, data: pack };
  } catch (error) {
    return refusal(error, "pack");
  }
}

export async function createSticker(input: {
  packId: string;
  code: string;
  name: string;
  rarity: string;
  weight: number;
  imageKey: string;
}): Promise<Result<{ id: string }>> {
  const userId = await requireUser();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
  }

  if (!(await isAdmin())) {
    return NOT_ADMIN;
  }

  if (!RARITIES.includes(input.rarity as Rarity)) {
    return { ok: false, code: "BAD_RARITY", message: "Unknown rarity." };
  }

  if (!(Number.isInteger(input.weight) && input.weight > 0)) {
    return {
      ok: false,
      code: "BAD_WEIGHT",
      message: "A weight must be a whole number above zero.",
    };
  }

  try {
    const sticker = await withUser(userId, (tx) =>
      tx.sticker.create({
        data: {
          packId: input.packId,
          code: input.code.trim(),
          name: input.name.trim(),
          rarity: input.rarity as Rarity,
          weight: input.weight,
          imageKey: input.imageKey.trim(),
        },
        select: { id: true },
      })
    );

    revalidatePath("/admin/catalogue");
    revalidatePath("/store");
    revalidatePath("/search");
    return { ok: true, data: sticker };
  } catch (error) {
    return refusal(error, "sticker");
  }
}
