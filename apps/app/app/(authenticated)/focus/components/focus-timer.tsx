"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Progress } from "@repo/design-system/components/ui/progress";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  abandonSession,
  completeSession,
  startSession,
} from "@/app/actions/economy";

/**
 * The countdown is decoration.
 *
 * It exists so there is something to look at; it decides nothing. The server
 * stamped `earnsAt` from its own clock when the session started and compares its
 * own clock against that value when asked to pay, so a browser whose clock is
 * wrong, or a tab left open and resumed, changes the time this takes by exactly
 * nothing. v1 is why that is worth saying out loud: a `localStorage` flag there
 * turned twenty-five minutes into twenty-five seconds, and the browser then told
 * the server what it had earned.
 */

interface RunningSession {
  earnsAt: string;
  id: string;
  plannedMinutes: number;
  startedAt: string;
}

const LENGTHS = [10, 25, 50] as const;

const SECOND = 1000;

function remainingSeconds(earnsAt: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(earnsAt) - now) / SECOND));
}

function clockFace(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function FocusTimer({ running }: { running: RunningSession | null }) {
  const [pending, start] = useTransition();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) {
      return;
    }

    const tick = setInterval(() => setNow(Date.now()), SECOND);
    return () => clearInterval(tick);
  }, [running]);

  function run(action: () => Promise<{ ok: boolean; message?: string }>) {
    start(async () => {
      const result = await action();

      if (!result.ok) {
        toast.error(result.message ?? "That did not work.");
      }
    });
  }

  if (!running) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-muted-foreground text-sm">
          Pick a length. The server starts the clock, so this is the last say
          the browser has in it.
        </p>
        <div className="flex flex-wrap gap-2">
          {LENGTHS.map((minutes) => (
            <Button
              disabled={pending}
              key={minutes}
              onClick={() => run(() => startSession(minutes))}
              variant={minutes === 25 ? "default" : "outline"}
            >
              {minutes} minutes
            </Button>
          ))}
        </div>
        <p className="text-muted-foreground text-xs">
          Ten minutes earns 4, twenty-five earns 10, fifty earns 20 — pay is by
          the minute, and every fourth session you finish adds 50 on top.
        </p>
      </div>
    );
  }

  const left = remainingSeconds(running.earnsAt, now);
  const total = running.plannedMinutes * 60;
  const done = left === 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline gap-3">
        <p className="font-semibold text-5xl tabular-nums">{clockFace(left)}</p>
        <p className="text-muted-foreground text-sm">
          of {running.plannedMinutes} minutes
        </p>
      </div>

      <Progress value={((total - left) / total) * 100} />

      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!done || pending}
          onClick={() => run(() => completeSession(running.id))}
        >
          {done ? "Collect" : "Collect when it finishes"}
        </Button>
        <Button
          disabled={pending}
          onClick={() => run(() => abandonSession(running.id))}
          variant="outline"
        >
          Give up
        </Button>
      </div>

      <p className="text-muted-foreground text-xs">
        Giving up earns nothing and writes no ledger row. Collecting early is
        refused by the server, not hidden by this button.
      </p>
    </div>
  );
}
