"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { cn } from "@repo/design-system/lib/utils";
import { MusicIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Playlist, Theme } from "@/app/lib/themes";

/**
 * The theme's music: v1's player, without v1's API key.
 *
 * v1 listed each playlist's tracks through the YouTube Data API, which needed
 * a key shipped to the browser. This embeds the playlist itself and lets
 * YouTube's own player do the queueing, so there is no key and no quota.
 *
 * Nothing plays, and nothing is requested from YouTube, until something is
 * picked. Closing the panel hides it and keeps the music going; "Stop" is what
 * ends it.
 */

type Source =
  | { kind: "track"; src: string; title: string }
  | (Playlist & { src: string });

function embedUrl(playlist: Playlist): string {
  const base = "https://www.youtube-nocookie.com/embed";
  const common = "autoplay=1&enablejsapi=1&rel=0";

  return playlist.kind === "playlist"
    ? `${base}/videoseries?list=${playlist.id}&${common}`
    : `${base}/${playlist.id}?${common}`;
}

export function MusicPlayer({
  music,
  volume,
}: {
  music: NonNullable<Theme["music"]>;
  /** 0 to 100, the same setting the alarm and the sound bites use. */
  volume: number;
}) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const audio = useRef<HTMLAudioElement>(null);

  const sources: Source[] = [
    ...(music.track ? [{ kind: "track" as const, ...music.track }] : []),
    ...music.playlists.map((playlist) => ({
      ...playlist,
      src: embedUrl(playlist),
    })),
  ];

  // The embedded player takes its volume as a message, and only listens once
  // it has loaded — hence the "load" listener in the effect below.
  function sendVolume() {
    frame.current?.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func: "setVolume", args: [volume] }),
      "https://www.youtube-nocookie.com"
    );
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-applied when the source changes, because that is a new player.
  useEffect(() => {
    if (audio.current) {
      audio.current.volume = Math.min(1, Math.max(0, volume / 100));
    }
    sendVolume();

    // A player that has only just been mounted is not listening yet.
    const player = frame.current;
    player?.addEventListener("load", sendVolume);
    return () => player?.removeEventListener("load", sendVolume);
  }, [volume, source]);

  return (
    <div className="fixed right-4 bottom-4 z-40 flex flex-col items-end gap-2">
      {/* Hidden rather than unmounted, so closing the panel is not "stop". */}
      <div
        className={cn(
          "w-72 flex-col gap-3 rounded-xl border bg-background p-4 shadow-lg",
          open ? "flex" : "hidden"
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="font-semibold text-sm">Music</p>
            <p className="text-muted-foreground text-xs">{music.credit}</p>
          </div>
          <Button
            aria-label="Hide the music panel"
            onClick={() => setOpen(false)}
            size="icon"
            variant="ghost"
          >
            <XIcon className="size-4" />
          </Button>
        </div>

        {source?.kind === "track" && (
          // biome-ignore lint/a11y/useMediaCaption: instrumental music, with nothing to caption.
          <audio
            autoPlay
            className="w-full"
            controls
            loop
            ref={audio}
            src={source.src}
          />
        )}
        {source && source.kind !== "track" && (
          <iframe
            allow="autoplay; encrypted-media"
            className="aspect-video w-full rounded-md"
            ref={frame}
            // The page's own policy is `no-referrer`, and YouTube refuses to
            // play an embed that does not say where it is embedded.
            referrerPolicy="strict-origin-when-cross-origin"
            src={source.src}
            title={source.title}
          />
        )}

        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
          {sources.map((item) => (
            <li key={item.src}>
              <button
                className={cn(
                  "w-full rounded-md border-2 border-transparent px-2 py-1 text-left text-sm hover:bg-muted",
                  source?.src === item.src && "sticker-playing"
                )}
                onClick={() => setSource(item)}
                type="button"
              >
                {item.title}
              </button>
            </li>
          ))}
        </ul>

        {source && (
          <Button onClick={() => setSource(null)} size="sm" variant="outline">
            Stop
          </Button>
        )}
      </div>

      <Button
        aria-expanded={open}
        aria-label={open ? "Hide the music panel" : "Show the music panel"}
        className="rounded-full shadow-lg"
        onClick={() => setOpen((value) => !value)}
        size="icon"
        variant={source ? "default" : "outline"}
      >
        <MusicIcon className="size-4" />
      </Button>
    </div>
  );
}
