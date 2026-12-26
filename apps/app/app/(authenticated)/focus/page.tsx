import { auth } from "@repo/auth/server";
import { balanceWithin, databaseNow, withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { currentTheme } from "@/app/lib/current-theme";
import { requireUser } from "@/app/lib/current-user";
import { CurrencyLabel } from "../components/currency";
import { Header } from "../components/header";
import { FocusTimer } from "./components/focus-timer";

export const metadata: Metadata = {
  title: "Focus",
  description: "A session the server times.",
};

const Focus = async () => {
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  // One transaction, not three. Each `withUser` holds a pooled connection
  // while it runs and waits at most two seconds for one, so a page that opens
  // several for the same identity is competing with itself for the pool under
  // load — and the identity is the same in all of them, so there was never a
  // reason for more than one.
  //
  // `serverNow` comes from Postgres, not from this Node process. `earnsAt` is
  // stamped by Postgres `now()` and `completeFocusSession` compares Postgres
  // `now()` against it, so the countdown subtracting one clock from the other
  // is the same clock on both sides. On Vercel plus Neon the Node and
  // Postgres hosts are different machines, and the difference, while small,
  // was real.
  const { running, balance, completed, serverNow } = await withUser(
    userId,
    async (tx) => ({
      balance: await balanceWithin(tx, userId),
      completed: await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          completedSessions: true,
          workMinutes: true,
          shortBreakMinutes: true,
          longBreakMinutes: true,
          volume: true,
        },
      }),
      running: await tx.focusSession.findFirst({
        // A partial unique index allows only one of these, so findFirst is not
        // a guess about which.
        where: { state: "RUNNING" },
        select: {
          id: true,
          startedAt: true,
          earnsAt: true,
          plannedMinutes: true,
        },
      }),
      serverNow: await databaseNow(tx),
    })
  );

  // The bonus lands on every fourth completion, counted by the server. With 3
  // finished the next one pays it; with 0 there are four to go.
  const { theme } = await currentTheme();
  const untilBonus = 4 - (completed.completedSessions % 4);

  return (
    <>
      <Header page="Focus" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="grid gap-4 md:grid-cols-[2fr_1fr]">
          <div className="rounded-xl bg-muted/50 p-6">
            <FocusTimer
              alarm={theme.alarm}
              completedSessions={completed.completedSessions}
              preferences={{
                workMinutes: completed.workMinutes,
                shortBreakMinutes: completed.shortBreakMinutes,
                longBreakMinutes: completed.longBreakMinutes,
                volume: completed.volume,
              }}
              running={
                running && {
                  id: running.id,
                  startedAt: running.startedAt.toISOString(),
                  earnsAt: running.earnsAt.toISOString(),
                  plannedMinutes: running.plannedMinutes,
                }
              }
              serverNow={serverNow.getTime()}
            />
          </div>
          <div className="flex flex-col gap-4">
            <div className="rounded-xl bg-muted/50 p-6">
              <p className="text-muted-foreground text-sm">
                <CurrencyLabel theme={theme} />
              </p>
              <p className="font-semibold text-3xl tabular-nums">{balance}</p>
            </div>
            <div className="rounded-xl bg-muted/50 p-6">
              <p className="text-muted-foreground text-sm">Sessions finished</p>
              <p className="font-semibold text-3xl tabular-nums">
                {completed.completedSessions}
              </p>
              <p className="text-muted-foreground text-xs">
                {untilBonus === 1
                  ? "the next one you finish pays the 50 bonus"
                  : `${untilBonus} more for the 50 bonus`}
              </p>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default Focus;
