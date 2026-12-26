/**
 * Themes, and which pack wears which.
 *
 * A theme is everything about the app that is not the mechanics: the colours,
 * what the currency is called, the sound a finished session makes, the music.
 * v1 had exactly one of these and it was welded in — 100Devs stickers, Leon's
 * voice, Micro Leons. Here it is one entry in a list, and a pack names the
 * entry it belongs to in `pack.theme`.
 *
 * The app wears the theme of the user's *current pack*: the one they last
 * opened, or picked in Settings. So moving on to a different set of stickers
 * later is a new pack with a new key here, and nobody's 100Devs stickers go
 * anywhere — the collection shows every pack whatever the theme is.
 *
 * Definitions live in code and not in a table because a theme is CSS and
 * assets as much as it is data: adding one is a change to the app either way.
 */

export interface Playlist {
  /** A YouTube playlist id, or a single video id for `kind: "video"`. */
  id: string;
  kind: "playlist" | "video";
  title: string;
}

export interface Theme {
  /** A sound file played when a session or a break ends. Null is the tone. */
  alarm: string | null;
  /** Confetti when a pack is opened, as v1 threw. */
  confetti: boolean;
  /** What the balance is headed, and the icon beside it. */
  currency: { icon: string | null; name: string };
  key: string;
  label: string;
  music: null | {
    credit: string;
    playlists: Playlist[];
    /** A hosted track, played by the browser rather than by YouTube. */
    track: null | { src: string; title: string };
  };
}

const PLAIN: Theme = {
  key: "plain",
  label: "Plain",
  currency: { name: "Balance", icon: null },
  alarm: null,
  confetti: false,
  music: null,
};

const HUNDRED_DEVS_ROOT = "/packs/100devs";

/**
 * v1, as it was. The stickers are the 100Devs community's Twitch and Discord
 * emotes, the sound bites are Leon Noel's, and the music is ChrisPNugget's —
 * the same seven albums v1's "100Devs Collection" queued, plus the Lofi Girl
 * stream it offered beside them.
 */
const HUNDRED_DEVS: Theme = {
  key: "100devs",
  label: "100Devs",
  currency: {
    name: "Micro Leons",
    icon: `${HUNDRED_DEVS_ROOT}/microLeon.png`,
  },
  alarm: `${HUNDRED_DEVS_ROOT}/sounds/alarm.wav`,
  confetti: true,
  music: {
    credit: "Our very own @ChrisPNugget",
    track: {
      src: `${HUNDRED_DEVS_ROOT}/sounds/our_owns_music.wav`,
      title: "Our Own's Music",
    },
    playlists: [
      {
        kind: "playlist",
        id: "OLAK5uy_nuIjhkZFBEnxmp3kyvsV2m-iHxUVbPjhE",
        title: "Neon Fangs",
      },
      {
        kind: "playlist",
        id: "OLAK5uy_m8t72fbuwnVG_pbV6xLi3nfs38JYmt_0g",
        title: "Sleep Therapy",
      },
      {
        kind: "playlist",
        id: "OLAK5uy_nEVoe7Zz1LVU-cK_kxXS5BC0fly0Pvl3k",
        title: "House of Glass",
      },
      {
        kind: "playlist",
        id: "OLAK5uy_kQLJTjYJuxTvILfdhT4_LJlsoUwUYSGl8",
        title: "Light",
      },
      {
        kind: "playlist",
        id: "OLAK5uy_mR6tcHnR49kYnsf7vq-dORhfL4xNIoZxY",
        title: "Chill",
      },
      {
        kind: "playlist",
        id: "OLAK5uy_l4l8362TTRn9GPrcSwl4d__Ev7Ki7tImc",
        title: "Think",
      },
      {
        kind: "playlist",
        id: "OLAK5uy_leqirmytI20aewLNoqCFouRotKjV2gq8M",
        title: "Cherry Blossom",
      },
      { kind: "video", id: "jfKfPfyJRdk", title: "Lofi Hip Hop" },
    ],
  },
};

const THEMES: Record<string, Theme> = {
  [PLAIN.key]: PLAIN,
  [HUNDRED_DEVS.key]: HUNDRED_DEVS,
};

/** A key this build does not know is the plain theme, not an error. */
export function themeFor(key: string | null | undefined): Theme {
  return (key && THEMES[key]) || PLAIN;
}

/**
 * Where a sticker's image or sound is served from, or null if it has none.
 *
 * `image_key` and `sound_key` are paths under the app's `public/` directory.
 * Only keys under `packs/` have a file behind them: the starter pack's keys
 * were written before any art existed and point at nothing, so those stickers
 * are drawn as their name instead of as a broken image.
 */
export function assetUrl(key: string | null | undefined): string | null {
  return key?.startsWith("packs/") ? `/${key}` : null;
}
