"use client";

import { cn } from "@repo/design-system/lib/utils";
import Image from "next/image";
import { useState } from "react";
import { playSound } from "@/app/lib/sound";

/**
 * A sticker, drawn as its image when it has one and as its name when it does
 * not — the starter pack has no art, and a name is better than a broken image.
 *
 * A sticker with a sound plays it when clicked, with the glow v1 gave the one
 * that was playing. `unoptimized` because these are small PNGs served from the
 * app's own `public/`, some of them animated, and the optimiser would add a
 * round trip to save nothing.
 */
export function StickerArt({
  name,
  image,
  sound = null,
  volume = 0,
  size = 64,
  className,
}: {
  name: string;
  image: string | null;
  sound?: string | null;
  volume?: number;
  size?: number;
  className?: string;
}) {
  const [playing, setPlaying] = useState(false);

  const art = image ? (
    <Image
      alt={name}
      className="object-contain"
      height={size}
      src={image}
      style={{ height: size, width: size }}
      unoptimized
      width={size}
    />
  ) : (
    <span
      className="flex items-center justify-center rounded-md bg-muted px-2 text-center text-muted-foreground text-xs"
      style={{ height: size, minWidth: size }}
    >
      {name}
    </span>
  );

  if (!sound) {
    return <span className={cn("inline-flex", className)}>{art}</span>;
  }

  return (
    <button
      aria-label={`Play ${name}`}
      className={cn(
        "inline-flex cursor-pointer rounded-md border-2 border-transparent transition",
        playing && "sticker-playing",
        className
      )}
      onClick={() => {
        const audio = playSound(sound, volume);

        if (audio) {
          setPlaying(true);
          audio.addEventListener("ended", () => setPlaying(false), {
            once: true,
          });
          audio.addEventListener("error", () => setPlaying(false), {
            once: true,
          });
        }
      }}
      title={`${name} — click to play`}
      type="button"
    >
      {art}
    </button>
  );
}
