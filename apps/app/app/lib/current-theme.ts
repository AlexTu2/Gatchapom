import { withUser } from "@repo/database/scoped";
import { cache } from "react";
import { requireUser } from "./current-user";
import { type Theme, themeFor } from "./themes";

/**
 * The theme the signed-in user is wearing, and the pack it came from.
 *
 * Read once per request: the layout needs it for the colours and the music,
 * and most pages need it again for what the currency is called.
 */
export const currentTheme = cache(
  async (): Promise<{
    packId: string | null;
    theme: Theme;
    volume: number;
  }> => {
    const userId = await requireUser();

    if (!userId) {
      return { packId: null, theme: themeFor(null), volume: 50 };
    }

    const me = await withUser(userId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          volume: true,
          currentPack: { select: { id: true, theme: true, active: true } },
        },
      })
    );

    // A pack that has been retired stops lending its theme.
    const pack = me.currentPack?.active ? me.currentPack : null;

    return {
      packId: pack?.id ?? null,
      theme: themeFor(pack?.theme),
      volume: me.volume,
    };
  }
);
