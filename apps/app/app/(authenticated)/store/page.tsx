import { auth } from "@repo/auth/server";
import { balanceWithin, withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { currentTheme } from "@/app/lib/current-theme";
import { requireUser } from "@/app/lib/current-user";
import { assetUrl, themeFor } from "@/app/lib/themes";
import { CurrencyLabel } from "../components/currency";
import { Header } from "../components/header";
import { StickerArt } from "../components/sticker-art";
import { WearPack } from "../components/wear-pack";
import { PackBuyer } from "./components/pack-buyer";

export const metadata: Metadata = {
  title: "Store",
  description: "Packs, opened by the server.",
};

/**
 * There is no upload control on this page, for anyone.
 *
 * v1 showed "Upload Stickers" to every signed-in user, and the catalogue tables
 * here are admin-write, so a member pressing one would be refused by the
 * database anyway. Not shipping the button is the honest version of that.
 */
const Store = async () => {
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  // One transaction, not two. A balance read in a separate transaction from
  // the catalogue can be a purchase older or newer than the prices shown
  // beside it, and the buttons are enabled from that number.
  const { balance, packs } = await withUser(userId, async (tx) => ({
    balance: await balanceWithin(tx, userId),
    packs: await tx.pack.findMany({
      // Name breaks the tie: three packs share a price, and without it the
      // order they are listed in is whatever the database felt like.
      orderBy: [{ priceCoins: "asc" }, { name: "asc" }],
      select: {
        cardCount: true,
        id: true,
        name: true,
        priceCoins: true,
        theme: true,
        stickers: {
          orderBy: [{ weight: "desc" }, { name: "asc" }],
          select: {
            id: true,
            imageKey: true,
            name: true,
            rarity: true,
            soundKey: true,
            weight: true,
          },
          where: { active: true },
        },
      },
      where: { active: true },
    }),
  }));

  const wearing = await currentTheme();

  return (
    <>
      <Header page="Store" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="rounded-xl bg-muted/50 p-6">
          <p className="text-muted-foreground text-sm">
            <CurrencyLabel theme={wearing.theme} />
          </p>
          <p className="font-semibold text-3xl tabular-nums">{balance}</p>
        </div>

        {packs.length === 0 && (
          <div className="rounded-xl bg-muted/50 p-6">
            <p className="font-medium">The catalogue is empty.</p>
            <p className="text-muted-foreground text-sm">
              Packs and stickers are admin-write, so they are seeded by whoever
              deploys: <code>bun run seed</code>.
            </p>
          </div>
        )}

        {packs.map((pack) => {
          const totalWeight = pack.stickers.reduce(
            (sum, sticker) => sum + sticker.weight,
            0
          );

          const theme = themeFor(pack.theme);
          const illustrated = pack.stickers.some((sticker) =>
            assetUrl(sticker.imageKey)
          );
          const flat = pack.stickers.every(
            (sticker) => sticker.weight === pack.stickers[0]?.weight
          );

          return (
            <div className="rounded-xl bg-muted/50 p-6" key={pack.id}>
              <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
                <div className="flex flex-col gap-1">
                  <p className="font-semibold text-lg">{pack.name}</p>
                  <p className="text-muted-foreground text-sm">
                    {pack.priceCoins} for {pack.cardCount}{" "}
                    {pack.cardCount === 1 ? "sticker" : "stickers"} ·{" "}
                    {theme.label} theme
                  </p>
                </div>
                <WearPack
                  current={wearing.packId === pack.id}
                  label={`Use the ${theme.label} theme`}
                  packId={pack.id}
                />
              </div>

              <PackBuyer
                balance={balance}
                confetti={theme.confetti}
                packId={pack.id}
                priceCoins={pack.priceCoins}
                volume={wearing.volume}
              />

              <div className="mt-4 border-t pt-4">
                <p className="mb-2 text-muted-foreground text-xs">
                  What is in it, and how often — published rather than guessed
                  at, because the weights are the server's and not the
                  browser's.
                </p>
                {illustrated && (
                  <>
                    {flat && (
                      <p className="mb-3 text-sm">
                        {pack.stickers.length} stickers, each equally likely:{" "}
                        {(100 / pack.stickers.length).toFixed(1)}%. The ones
                        with a border play a sound.
                      </p>
                    )}
                    <ul className="flex flex-wrap gap-2">
                      {pack.stickers.map((sticker) => (
                        <li key={sticker.id}>
                          <StickerArt
                            className={
                              sticker.soundKey ? "border-border" : undefined
                            }
                            image={assetUrl(sticker.imageKey)}
                            name={sticker.name}
                            size={40}
                            sound={assetUrl(sticker.soundKey)}
                            volume={wearing.volume}
                          />
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <ul
                  className={
                    illustrated && flat
                      ? "hidden"
                      : "grid gap-1 text-sm md:grid-cols-2"
                  }
                >
                  {pack.stickers.map((sticker) => (
                    <li
                      className="flex justify-between gap-4 tabular-nums"
                      key={sticker.id}
                    >
                      <span>
                        {sticker.name}{" "}
                        <span className="text-muted-foreground">
                          {sticker.rarity.toLowerCase()}
                        </span>
                      </span>
                      <span className="text-muted-foreground">
                        {((sticker.weight / totalWeight) * 100).toFixed(1)}%
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};

export default Store;
