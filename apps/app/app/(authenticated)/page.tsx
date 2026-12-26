import { auth } from "@repo/auth/server";
import { balanceWithin, withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import dynamic from "next/dynamic";
import Link from "next/link";
import { currentTheme } from "@/app/lib/current-theme";
import { requireUser } from "@/app/lib/current-user";
import { env } from "@/env";
import { AvatarStack } from "./components/avatar-stack";
import { CurrencyLabel } from "./components/currency";
import { Cursors } from "./components/cursors";
import { Header } from "./components/header";
import { LocalTime } from "./components/local-time";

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
  // requireUser is where ensureUser lives now, because every page needs the row
  // and not only this one — signing in returns people to the page they asked
  // for, so the dashboard is often not the first one they load.
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  // One transaction for the whole tile row. This was four — `balanceOf` plus
  // three `withUser` calls — which meant four connections, four
  // `set_config('app.user_id', ...)` round trips and four snapshots for one
  // page, and a balance that could be read a moment before or after the
  // session it is shown beside.
  const { balance, collection, completed, running } = await withUser(
    userId,
    async (tx) => ({
      balance: await balanceWithin(tx, userId),
      collection: await tx.userSticker.aggregate({
        _count: { stickerId: true },
        _sum: { count: true },
      }),
      completed: await tx.user.findUniqueOrThrow({
        select: { completedSessions: true },
        where: { id: userId },
      }),
      running: await tx.focusSession.findFirst({
        select: { earnsAt: true },
        where: { state: "RUNNING" },
      }),
    })
  );

  const { theme } = await currentTheme();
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
            <p className="text-muted-foreground text-sm">
              <CurrencyLabel theme={theme} />
            </p>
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
                It earns from <LocalTime at={running.earnsAt} />, by the
                server&apos;s clock and no other.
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
