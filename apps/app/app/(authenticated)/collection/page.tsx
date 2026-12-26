import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { currentTheme } from "@/app/lib/current-theme";
import { requireUser } from "@/app/lib/current-user";
import { assetUrl } from "@/app/lib/themes";
import { Header } from "../components/header";
import { StickerArt } from "../components/sticker-art";

export const metadata: Metadata = {
  title: "Collection",
  description: "What you own, keyed by sticker and not by file name.",
};

const Collection = async () => {
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  // No `where` on the user: the policy is what narrows this, and the isolation
  // test is what proves the policy does.
  // The catalogue count comes from the same transaction. `sticker` is readable
  // to everyone — it is the shop window, not anybody's property — so this is
  // how many there are to find, not how many this user may see.
  const { owned, catalogue } = await withUser(userId, async (tx) => ({
    owned: await tx.userSticker.findMany({
      orderBy: [{ count: "desc" }, { firstOwnedAt: "asc" }],
      select: {
        count: true,
        firstOwnedAt: true,
        sticker: {
          select: {
            id: true,
            imageKey: true,
            name: true,
            rarity: true,
            soundKey: true,
            pack: { select: { name: true } },
          },
        },
      },
    }),
    catalogue: await tx.sticker.count(),
  }));

  const total = owned.reduce((sum, row) => sum + row.count, 0);
  const { volume } = await currentTheme();

  return (
    <>
      <Header page="Collection" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="grid auto-rows-min gap-4 md:grid-cols-2">
          <div className="rounded-xl bg-muted/50 p-6">
            <p className="text-muted-foreground text-sm">Stickers owned</p>
            <p className="font-semibold text-3xl tabular-nums">{total}</p>
          </div>
          <div className="rounded-xl bg-muted/50 p-6">
            <p className="text-muted-foreground text-sm">Different ones</p>
            <p className="font-semibold text-3xl tabular-nums">
              {owned.length}
              <span className="font-normal text-base text-muted-foreground">
                {" "}
                of {catalogue}
              </span>
            </p>
          </div>
        </div>

        {owned.length === 0 ? (
          <div className="rounded-xl bg-muted/50 p-6">
            <p className="font-medium">Nothing yet.</p>
            <p className="text-muted-foreground text-sm">
              Finish a session, then open a pack.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 rounded-xl bg-muted/50 p-6 md:grid-cols-3">
            {owned.map((row) => (
              <div
                className="flex items-center justify-between gap-4 rounded-lg border p-4"
                key={row.sticker.id}
              >
                {assetUrl(row.sticker.imageKey) && (
                  <StickerArt
                    image={assetUrl(row.sticker.imageKey)}
                    name={row.sticker.name}
                    size={56}
                    sound={assetUrl(row.sticker.soundKey)}
                    volume={volume}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{row.sticker.name}</p>
                  <p className="text-muted-foreground text-xs">
                    {row.sticker.rarity.toLowerCase()} · {row.sticker.pack.name}
                  </p>
                </div>
                <p className="font-semibold tabular-nums">×{row.count}</p>
              </div>
            ))}
          </div>
        )}

        <p className="text-muted-foreground text-xs">
          Keyed by sticker id. v1 keyed a collection by the sticker&apos;s file
          name, so renaming a file silently erased it from every collection.
        </p>
      </div>
    </>
  );
};

export default Collection;
