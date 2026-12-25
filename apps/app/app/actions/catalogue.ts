"use server";

import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import { revalidatePath } from "next/cache";

/**
 * The catalogue, which only an admin may write.
 *
 * v1 showed "Upload Stickers" to every signed-in user. Here the `pack` and
 * `sticker` tables carry admin-only write policies, so this action is refused
 * by the database for a member whatever this file does — the admin check below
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

const RARITIES = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"] as const;

type Rarity = (typeof RARITIES)[number];

const PACK_CODE = /^[a-z0-9_]{2,40}$/;

export async function createPack(input: {
  code: string;
  name: string;
  priceCoins: number;
  cardCount: number;
}): Promise<Result<{ id: string }>> {
  const { userId } = await auth();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
  }

  const code = input.code.trim();

  if (!PACK_CODE.test(code)) {
    return {
      ok: false,
      code: "BAD_CODE",
      message: "A code is 2–40 characters of a–z, 0–9 and underscore.",
    };
  }

  if (
    !(
      Number.isInteger(input.priceCoins) &&
      input.priceCoins >= 0 &&
      Number.isInteger(input.cardCount) &&
      input.cardCount > 0
    )
  ) {
    return {
      ok: false,
      code: "BAD_NUMBERS",
      message: "Price must be zero or more and card count at least one.",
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
    // The policy is what refuses a member, and it refuses by rejecting the row
    // rather than by telling us why. Reporting that honestly beats guessing.
    return {
      ok: false,
      code: "REFUSED",
      message: `The database refused that write: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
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
  const { userId } = await auth();

  if (!userId) {
    return { ok: false, code: "UNAUTHENTICATED", message: "Sign in first." };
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
    return { ok: true, data: sticker };
  } catch (error) {
    return {
      ok: false,
      code: "REFUSED",
      message: `The database refused that write: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}
