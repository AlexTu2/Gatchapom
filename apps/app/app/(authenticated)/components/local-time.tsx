"use client";

import { useEffect, useState } from "react";

/**
 * A clock time rendered in the reader's timezone.
 *
 * Server components used to format these with `toLocaleTimeString("en-GB")`,
 * which takes the *server's* zone — UTC on Vercel — so every reader was shown
 * UTC and told it was their local time. Formatting in the browser is the fix,
 * but a browser's zone is not knowable during server rendering, so the first
 * paint would not match the hydrated one.
 *
 * So both sides render UTC first, deterministically, and the zone is swapped
 * for the reader's own once mounted. That is a real state change rather than a
 * hydration patch, so React updates the text instead of warning about it, and
 * the UTC value is never silently left behind. The `<time>` element carries
 * the full instant either way.
 */
export function LocalTime({ at }: { at: Date | number | string }) {
  const when = new Date(at);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  return (
    <time dateTime={when.toISOString()}>
      {when.toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        // Undefined means "the host's zone", which is the browser's once
        // mounted and the server's before that — hence the explicit UTC.
        timeZone: mounted ? undefined : "UTC",
      })}
      {mounted ? "" : " UTC"}
    </time>
  );
}
