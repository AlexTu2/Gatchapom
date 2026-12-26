/**
 * Play a sound file at the user's volume (0 to 100).
 *
 * Failure is silent on purpose. A browser that will not play audio before the
 * page has been clicked is behaving correctly, and nothing in the app depends
 * on a sound having been heard.
 */
export function playSound(
  url: string,
  volume: number
): HTMLAudioElement | null {
  if (volume <= 0 || typeof window === "undefined") {
    return null;
  }

  const audio = new Audio(url);
  audio.volume = Math.min(1, Math.max(0, volume / 100));
  audio.play().catch(() => undefined);
  return audio;
}

/**
 * Play several, one after another. v1 did the same when a purchase drew more
 * than one sticker with a sound bite: ten at once is noise, ten in a row is a
 * joke that keeps going.
 */
export function playInTurn(urls: string[], volume: number): void {
  const [first, ...rest] = urls;

  if (!first) {
    return;
  }

  const audio = playSound(first, volume);

  if (!audio) {
    return;
  }

  const next = () => playInTurn(rest, volume);
  audio.addEventListener("ended", next, { once: true });
  audio.addEventListener("error", next, { once: true });
}
