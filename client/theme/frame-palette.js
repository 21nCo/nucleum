/**
 * Frame palette tokens.
 *
 * A colour scheme flagged `hasFramePalette` defines a frame copy (`f*`) and a
 * content copy (`c*`) of each role below, plus `fonaps3`, the colour drawn on
 * the selected frame accent. ThemeLayer remaps the role variables to the frame
 * copies inside `.app-chrome` and back to the content copies inside
 * `.app-content`. The tokens are only read through those CSS variables:
 * the Tailwind theme emits them as the same `--colors-*` RGB triplets the
 * themer writes, without making them Tailwind colours.
 */
export const FRAME_PALETTE_ROLES = [
  "bgs1",
  "bgs2",
  "bgs3",
  "bgs4",
  "bgs5",
  "fgs1",
  "fgs2",
  "fgs3",
  "fgs4",
  "brs1",
  "brs2",
  "brs3",
  "brs4",
  "aps1",
  "aps2",
  "aps3"
];

export const FRAME_PALETTE_TOKENS = [
  ...FRAME_PALETTE_ROLES.map((role) => `f${role}`),
  ...FRAME_PALETTE_ROLES.map((role) => `c${role}`),
  "fonaps3"
];

/**
 * Splits a colour scheme's colours into the shared roles, which become
 * Tailwind colours, and its frame palette tokens, which are emitted only as
 * CSS variables so they do not add utilities (for example the safelisted
 * gradient stops at every opacity step) to every product's stylesheet.
 *
 * @param {Readonly<Record<string, string | undefined>>} colors
 * @returns {{ colors: Record<string, string>, framePalette: Record<string, string> }}
 */
export function splitFramePalette(colors) {
  /** @type {Record<string, string>} */
  const shared = {};
  /** @type {Record<string, string>} */
  const framePalette = {};
  for (const [name, value] of Object.entries(colors)) {
    if (value === undefined) {
      continue;
    }
    if (FRAME_PALETTE_TOKENS.includes(name)) {
      framePalette[name] = value;
    } else {
      shared[name] = value;
    }
  }
  return { colors: shared, framePalette };
}

/**
 * Frame tone setting. `match` draws the frame in the scheme's own colours
 * (or its authored frame palette); `dark` draws a light scheme's frame with
 * the colours of its dark sibling.
 */
export const FrameTone = Object.freeze({
  Match: "match",
  Dark: "dark"
});

/**
 * Narrows a stored value to a known frame tone, falling back to `match`.
 *
 * @param {unknown} value
 * @returns {"match" | "dark"}
 */
export function resolveFrameTone(value) {
  return value === FrameTone.Dark ? FrameTone.Dark : FrameTone.Match;
}

/**
 * @typedef {{
 *   id: string,
 *   isDark?: boolean,
 *   hasFramePalette?: boolean,
 *   darkFrameSourceId?: string,
 *   colors: Readonly<Record<string, string | undefined>>
 * }} FrameScheme
 */

/**
 * The dark scheme whose colours a light scheme borrows for a dark frame: its
 * `darkFrameSourceId`, else the scheme with the same id ending in `_dark`.
 * None for a dark scheme or one with its own frame palette.
 *
 * @template {FrameScheme} T
 * @param {T | null | undefined} scheme
 * @param {readonly T[]} schemes
 * @returns {T | undefined}
 */
export function resolveDarkFrameSource(scheme, schemes) {
  if (!scheme || scheme.isDark || scheme.hasFramePalette) return undefined;
  const sourceId =
    scheme.darkFrameSourceId ?? scheme.id.replace(/_light$/, "_dark");
  if (sourceId === scheme.id) return undefined;
  return schemes.find((candidate) => candidate.id === sourceId && candidate.isDark);
}

/**
 * Frame palette tokens for a light scheme drawn with a dark frame: the frame
 * copies come from the dark scheme, the content copies from the light one.
 * Text on the frame accent falls back to the dark scheme's accent, as it
 * does in the dark scheme itself.
 *
 * @param {Readonly<Record<string, string | undefined>>} lightColors
 * @param {Readonly<Record<string, string | undefined>>} darkColors
 * @returns {Record<string, string>}
 */
export function deriveFramePalette(lightColors, darkColors) {
  /** @type {Record<string, string>} */
  const tokens = {};
  for (const role of FRAME_PALETTE_ROLES) {
    const frame = darkColors[role];
    const content = lightColors[role];
    if (frame !== undefined) tokens[`f${role}`] = frame;
    if (content !== undefined) tokens[`c${role}`] = content;
  }
  const onAccent = darkColors.aps1;
  if (onAccent !== undefined) tokens.fonaps3 = onAccent;
  return tokens;
}

/**
 * Value of ThemeLayer's `data-frame-palette` attribute: present for a scheme
 * flagged `hasFramePalette`, and for a light scheme with a dark sibling when
 * the frame tone is dark, so the frame remap applies to them alone.
 *
 * @param {FrameScheme | null | undefined} colorScheme
 * @param {{ frameTone?: unknown, schemes?: readonly FrameScheme[] }} [options]
 * @returns {"" | undefined}
 */
export function resolveFramePaletteAttribute(colorScheme, options = {}) {
  if (colorScheme?.hasFramePalette) return "";
  if (
    resolveFrameTone(options.frameTone) === FrameTone.Dark &&
    resolveDarkFrameSource(colorScheme, options.schemes ?? [])
  ) {
    return "";
  }
  return undefined;
}
