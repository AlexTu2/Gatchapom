import { auth, currentUser } from "@repo/auth/server";
import { balanceOf, ensureUser, withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import dynamic from "next/dynamic";
import { env } from "@/env";
import { AvatarStack } from "./components/avatar-stack";
import { Cursors } from "./components/cursors";
import { Header } from "./components/header";

const title = "Gatchapom";
const description = "A focus timer that pays for sticker packs.";

const CollaborationProvider = dynamic(() =>
  import("./components/collaboration-provider").then(
    (mod) => mod.CollaborationProvider
  )
);

export const metadata: Metadata = {
  title,
  description,
};

const App = async () => {
  const { userId, redirectToSignIn } = await auth();

  if (!userId) {
    return redirectToSignIn();
  }

  const user = await currentUser();

  // Clerk owns the account; this is the first point at which we need our own
  // row, because every policy and foreign key hangs off it.
  await ensureUser(userId, {
    displayName: user?.firstName ?? null,
    avatarUrl: user?.imageUrl ?? null,
  });

  const balance = await balanceOf(userId);

  const collection = await withUser(userId, (tx) =>
    tx.userSticker.aggregate({
      _sum: { count: true },
      _count: { stickerId: true },
    })
  );

  const distinctStickers = collection._count.stickerId;
  const totalStickers = collection._sum.count ?? 0;

  return (
    <>
      <Header page="Your desk" pages={["Gatchapom"]}>
        {env.LIVEBLOCKS_SECRET && (
          <CollaborationProvider orgId={userId}>
            <AvatarStack />
            <Cursors />
          </CollaborationProvider>
        )}
      </Header>
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="grid auto-rows-min gap-4 md:grid-cols-3">
          <div className="rounded-xl bg-muted/50 p-6">
            <p className="text-muted-foreground text-sm">Balance</p>
            <p className="font-semibold text-3xl tabular-nums">{balance}</p>
            <p className="text-muted-foreground text-xs">
              summed from the ledger, never stored
            </p>
          </div>
          <div className="rounded-xl bg-muted/50 p-6">
            <p className="text-muted-foreground text-sm">Stickers owned</p>
            <p className="font-semibold text-3xl tabular-nums">
              {totalStickers}
            </p>
            <p className="text-muted-foreground text-xs">
              {distinctStickers} different
            </p>
          </div>
          <div className="rounded-xl bg-muted/50 p-6">
            <p className="text-muted-foreground text-sm">Focus</p>
            <p className="font-semibold text-3xl tabular-nums">—</p>
            <p className="text-muted-foreground text-xs">
              the timer arrives with the economy
            </p>
          </div>
        </div>
        <div className="min-h-[100vh] flex-1 rounded-xl bg-muted/50 md:min-h-min" />
      </div>
    </>
  );
};

export default App;
