"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Progress } from "@repo/design-system/components/ui/progress";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  abandonSession,
  completeSession,
  startSession,
} from "@/app/actions/economy";
import { playSound } from "@/app/lib/sound";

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
 *
 * The break afterwards is the opposite: entirely the browser's, because a break
 * earns nothing and so there is nothing to protect. It is not written down
 * anywhere, and closing the tab ends it.
 */

interface RunningSession {
  earnsAt: string;
  id: string;
  plannedMinutes: number;
  startedAt: string;
}

interface Preferences {
  longBreakMinutes: number;
  shortBreakMinutes: number;
  volume: number;
  workMinutes: number;
}

interface Break {
  endsAt: number;
  kind: "long" | "short";
}

const SECOND = 1000;

/** A plain sine tone, generated here. Original, and so needs nobody's licence. */
const TONE_HZ = 660;
const TONE_SECONDS = 0.18;

function remainingSeconds(target: number, now: number): number {
  return Math.max(0, Math.ceil((target - now) / SECOND));
}

function clockFace(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function playTone(volume: number): void {
  if (volume <= 0 || typeof window === "undefined") {
    return;
  }

  try {
    const audio = new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();

    oscillator.frequency.value = TONE_HZ;
    // A quarter of the nominal level at most: this is a notification, not music.
    gain.gain.value = (volume / 100) * 0.25;
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + TONE_SECONDS);
    oscillator.onended = () => audio.close();
  } catch {
    // A browser that refuses to make a sound before the page has been clicked
    // is behaving correctly; the visible countdown is the notification that
    // always works.
  }
}

/** The theme's alarm when it has one, the tone when it does not. */
function sound(alarm: string | null, volume: number): void {
  if (alarm) {
    playSound(alarm, volume);
    return;
  }

  playTone(volume);
}

export function FocusTimer({
  running,
  preferences,
  completedSessions,
  serverNow,
  alarm = null,
}: {
  /** A sound file from the current theme, played when time is up. */
  alarm?: string | null;
  running: RunningSession | null;
  preferences: Preferences;
  completedSessions: number;
  /** Postgres `now()`, read in the transaction that fetched the session. */
  serverNow: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // Seeded from the server's clock, not this machine's, so the first client
  // render produces the same digits the server sent and there is nothing for
  // React to patch.
  const [now, setNow] = useState(serverNow);
  const [rest, setRest] = useState<Break | null>(null);
  const soundedFor = useRef<string | null>(null);
  const skew = useRef(0);

  // How far this browser's clock is from the one that decides whether a
  // session has finished. Re-measured whenever the page is refreshed, which is
  // what `router.refresh()` below causes.
  //
  // `serverNow` is from before the response travelled, so this runs the
  // countdown a network round trip *behind* the server rather than ahead of
  // it. That is the direction to err in: Collect becomes clickable a moment
  // late instead of a moment early, and a session that looks finished is one
  // the server agrees is finished. Previously a browser clock running fast
  // enabled Collect early, and the server answered with an error.
  useEffect(() => {
    skew.current = serverNow - Date.now();
    setNow(serverNow);
  }, [serverNow]);

  useEffect(() => {
    if (!(running || rest)) {
      return;
    }

    const tick = setInterval(() => setNow(Date.now() + skew.current), SECOND);
    return () => clearInterval(tick);
  }, [running, rest]);

  // One tone per session, when its countdown reaches zero. The ref is what
  // keeps a re-render from sounding it again.
  useEffect(() => {
    if (!running) {
      return;
    }

    const due = remainingSeconds(Date.parse(running.earnsAt), now) === 0;

    if (due && soundedFor.current !== running.id) {
      soundedFor.current = running.id;
      sound(alarm, preferences.volume);
    }
  }, [running, now, preferences.volume, alarm]);

  // Ends the break when its time is up, and sounds the same tone. In an effect
  // rather than during render, so the state change is not a side effect of
  // drawing.
  useEffect(() => {
    if (rest && remainingSeconds(rest.endsAt, now) === 0) {
      setRest(null);
      sound(alarm, preferences.volume);
    }
  }, [rest, now, preferences.volume, alarm]);

  const run = useCallback(
    (
      action: () => Promise<{ ok: boolean; message?: string }>,
      onDone?: () => void
    ) => {
      start(async () => {
        // A refused action answers with `ok: false`; a dropped request still
        // rejects, and an uncaught rejection inside a transition replaces the
        // timer with an error boundary. Refreshing on the way out matters
        // here more than elsewhere: if the request did reach the server, the
        // session's real state is whatever the server wrote, not what this
        // component last drew.
        try {
          const result = await action();

          if (result.ok) {
            onDone?.();
            // The actions revalidate "/", which is not this page. Without this
            // a started session does not appear until something else
            // navigates.
            router.refresh();
            return;
          }

          toast.error(result.message ?? "That did not work.");
        } catch {
          toast.error("That did not reach the server. Reloading the timer.");
          router.refresh();
        }
      });
    },
    [router]
  );

  if (rest) {
    const left = remainingSeconds(rest.endsAt, now);
    const total =
      (rest.kind === "long"
        ? preferences.longBreakMinutes
        : preferences.shortBreakMinutes) * 60;

    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-baseline gap-3">
          <p
            className="font-semibold text-5xl tabular-nums"
            data-timer={rest.kind === "long" ? "long-break" : "short-break"}
          >
            {clockFace(left)}
          </p>
          <p className="text-muted-foreground text-sm">
            {rest.kind === "long" ? "long break" : "short break"}
          </p>
        </div>

        <Progress value={((total - left) / total) * 100} />

        <div>
          <Button onClick={() => setRest(null)} variant="outline">
            Skip the break
          </Button>
        </div>

        <p className="text-muted-foreground text-xs">
          A break earns nothing, so this one is only in your browser. Nothing is
          written down and closing the tab ends it.
        </p>
      </div>
    );
  }

  if (!running) {
    const lengths = [10, preferences.workMinutes, 50].filter(
      (minutes, index, all) => all.indexOf(minutes) === index
    );

    return (
      <div className="flex flex-col gap-4">
        <p className="text-muted-foreground text-sm">
          Pick a length. The server starts the clock, so this is the last say
          the browser has in it.
        </p>
        <div className="flex flex-wrap gap-2">
          {lengths.map((minutes) => (
            <Button
              disabled={pending}
              key={minutes}
              onClick={() => run(() => startSession(minutes))}
              variant={
                minutes === preferences.workMinutes ? "default" : "outline"
              }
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

  const left = remainingSeconds(Date.parse(running.earnsAt), now);
  const total = running.plannedMinutes * 60;
  const done = left === 0;

  function beginBreak() {
    // The completion that just happened is the next one after what the page was
    // rendered with, and every fourth earns the long break.
    const kind = (completedSessions + 1) % 4 === 0 ? "long" : "short";
    const minutes =
      kind === "long"
        ? preferences.longBreakMinutes
        : preferences.shortBreakMinutes;

    // `Date.now() + skew.current`, not `now`: `now` is state captured when
    // this handler was created, and Collect awaits a round trip before
    // `beginBreak` runs, so the break would start short by that round trip.
    // `skew` is a ref, so it reads current, and `Date.now()` is fresh — this
    // is both corrected and not stale, which neither of the earlier versions
    // was.
    setRest({
      kind,
      endsAt: Date.now() + skew.current + minutes * 60 * SECOND,
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline gap-3">
        <p className="font-semibold text-5xl tabular-nums" data-timer="work">
          {clockFace(left)}
        </p>
        <p className="text-muted-foreground text-sm">
          of {running.plannedMinutes} minutes
        </p>
      </div>

      <Progress value={((total - left) / total) * 100} />

      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!done || pending}
          onClick={() =>
            run(
              () => completeSession(running.id),
              () => beginBreak()
            )
          }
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
        Close the tab if you like — the clock is the server&apos;s, so the
        session is still running when you come back. Giving up earns nothing and
        writes no ledger row, and collecting early is refused by the server
        rather than hidden by this button.
      </p>
    </div>
  );
}
