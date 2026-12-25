import { auth, currentUser } from "@repo/auth/server";
import { balanceOf, ensureUser, withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import dynamic from "next/dynamic";
import Link from "next/link";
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

  const [collection, completed, running] = await Promise.all([
    withUser(userId, (tx) =>
      tx.userSticker.aggregate({
        _sum: { count: true },
        _count: { stickerId: true },
      })
    ),
    withUser(userId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { completedSessions: true },
      })
    ),
    withUser(userId, (tx) =>
      tx.focusSession.findFirst({
        where: { state: "RUNNING" },
        select: { earnsAt: true },
      })
    ),
  ]);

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
            <p className="text-muted-foreground text-sm">Sessions finished</p>
            <p className="font-semibold text-3xl tabular-nums">
              {completed.completedSessions}
            </p>
            <p className="text-muted-foreground text-xs">
              counted by the server, which is what decides the bonus
            </p>
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-2 rounded-xl bg-muted/50 p-6">
          {running ? (
            <>
              <p className="font-medium">A session is running.</p>
              <p className="text-muted-foreground text-sm">
                It earns from{" "}
                {running.earnsAt.toLocaleTimeString("en-GB", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
                , by the server&apos;s clock and no other.
              </p>
            </>
          ) : (
            <>
              <p className="font-medium">Nothing running.</p>
              <p className="text-muted-foreground text-sm">
                Start a session on Focus, then spend what it pays in the Store.
              </p>
            </>
          )}
          <p className="mt-auto text-muted-foreground text-xs">
            <Link className="underline" href="/focus">
              Focus
            </Link>{" "}
            ·{" "}
            <Link className="underline" href="/store">
              Store
            </Link>{" "}
            ·{" "}
            <Link className="underline" href="/collection">
              Collection
            </Link>
          </p>
        </div>
      </div>
    </>
  );
};

export default App;
