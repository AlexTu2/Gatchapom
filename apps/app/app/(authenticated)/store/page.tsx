import { auth } from "@repo/auth/server";
import { balanceOf, withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { requireUser } from "@/app/lib/current-user";
import { Header } from "../components/header";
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

  const [packs, balance] = await Promise.all([
    withUser(userId, (tx) =>
      tx.pack.findMany({
        where: { active: true },
        orderBy: { priceCoins: "asc" },
        select: {
          id: true,
          name: true,
          priceCoins: true,
          cardCount: true,
          stickers: {
            where: { active: true },
            orderBy: { weight: "desc" },
            select: { id: true, name: true, rarity: true, weight: true },
          },
        },
      })
    ),
    balanceOf(userId),
  ]);

  return (
    <>
      <Header page="Store" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="rounded-xl bg-muted/50 p-6">
          <p className="text-muted-foreground text-sm">Balance</p>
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

          return (
            <div className="rounded-xl bg-muted/50 p-6" key={pack.id}>
              <div className="mb-4 flex flex-col gap-1">
                <p className="font-semibold text-lg">{pack.name}</p>
                <p className="text-muted-foreground text-sm">
                  {pack.priceCoins} for {pack.cardCount}{" "}
                  {pack.cardCount === 1 ? "sticker" : "stickers"}
                </p>
              </div>

              <PackBuyer
                balance={balance}
                packId={pack.id}
                priceCoins={pack.priceCoins}
              />

              <div className="mt-4 border-t pt-4">
                <p className="mb-2 text-muted-foreground text-xs">
                  What is in it, and how often — published rather than guessed
                  at, because the weights are the server's and not the
                  browser's.
                </p>
                <ul className="grid gap-1 text-sm md:grid-cols-2">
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
