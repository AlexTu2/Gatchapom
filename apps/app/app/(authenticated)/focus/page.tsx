import { auth } from "@repo/auth/server";
import { balanceOf, withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { requireUser } from "@/app/lib/current-user";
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

  const [running, balance, completed] = await Promise.all([
    withUser(userId, (tx) =>
      tx.focusSession.findFirst({
        // A partial unique index allows only one of these, so findFirst is not
        // a guess about which.
        where: { state: "RUNNING" },
        select: {
          id: true,
          startedAt: true,
          earnsAt: true,
          plannedMinutes: true,
        },
      })
    ),
    balanceOf(userId),
    withUser(userId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          completedSessions: true,
          workMinutes: true,
          shortBreakMinutes: true,
          longBreakMinutes: true,
          volume: true,
        },
      })
    ),
  ]);

  // The bonus lands on every fourth completion, counted by the server. With 3
  // finished the next one pays it; with 0 there are four to go.
  const untilBonus = 4 - (completed.completedSessions % 4);

  return (
    <>
      <Header page="Focus" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="grid gap-4 md:grid-cols-[2fr_1fr]">
          <div className="rounded-xl bg-muted/50 p-6">
            <FocusTimer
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
              serverNow={Date.now()}
            />
          </div>
          <div className="flex flex-col gap-4">
            <div className="rounded-xl bg-muted/50 p-6">
              <p className="text-muted-foreground text-sm">Balance</p>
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
