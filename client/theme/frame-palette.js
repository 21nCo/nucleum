/**
 * Frame palette tokens.
 *
 * A colour scheme flagged `hasFramePalette` defines a frame copy (`f*`) and a
 * content copy (`c*`) of each role below, plus `fonaps3`, the colour drawn on
 * the selected frame accent. ThemeLayer remaps the role variables to the frame
 * copies inside `.app-chrome` and back to the content copies inside
 * `.app-content`. The tokens are only read through those CSS variables:
 * `generated/schemes.css` declares them as `--colors-*` RGB channels, like the
 * shared roles, without making them Tailwind colours.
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
 * Unrounded RGB channels (0 to 255) of an `hsl(h s% l%)` colour, or undefined
 * when the value is not in that form. Colour schemes write plain unsigned
 * numbers with percentages up to 100, and only those are read. The order of
 * the arithmetic decides the last digits written to `generated/schemes.css`.
 *
 * @param {string | undefined} value
 * @returns {[number, number, number] | undefined}
 */
function hslToRgb(value) {
  const match =
    /^hsl\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%\s*\)$/.exec(
      value ?? ""
    );
  if (!match) return undefined;
  if (Number(match[2]) > 100 || Number(match[3]) > 100) return undefined;
  const hue = (((Number(match[1]) % 360) + 360) % 360) / 360;
  const saturation = Number(match[2]) / 100;
  const lightness = Number(match[3]) / 100;
  const high =
    lightness < 0.5
      ? lightness * (1 + saturation)
      : lightness + saturation - lightness * saturation;
  const low = 2 * lightness - high;
  const channel = (/** @type {number} */ offset) => {
    let position = hue + offset;
    if (position < 0) position += 1;
    if (position > 1) position -= 1;
    if (6 * position < 1) return (low + (high - low) * 6 * position) * 255;
    if (2 * position < 1) return high * 255;
    if (3 * position < 2) {
      return (low + (high - low) * (2 / 3 - position) * 6) * 255;
    }
    return low * 255;
  };
  return [channel(1 / 3), channel(0), channel(-1 / 3)];
}

/**
 * Converts an `hsl(h s% l%)` colour to a comma-separated RGB triplet. The
 * `--colors-*` variables hold the same channels separated by spaces.
 *
 * @param {string} value
 * @returns {string}
 * @throws {Error} When the value is not in that form.
 */
export function toRgbTriplet(value) {
  const rgb = hslToRgb(value);
  if (!rgb) {
    throw new Error(`Expected an hsl(h s% l%) colour, found "${value}"`);
  }
  return rgb.join(", ");
}

/**
 * Relative luminance of an `hsl(h s% l%)` colour, or undefined when the value
 * is not in that form.
 *
 * @param {string | undefined} value
 * @returns {number | undefined}
 */
export function hslLuminance(value) {
  const rgb = hslToRgb(value);
  if (!rgb) return undefined;
  const [red, green, blue] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * WCAG contrast ratio between two `hsl()` colours (1 when either is unreadable).
 *
 * @param {string | undefined} a
 * @param {string | undefined} b
 */
export function contrastRatio(a, b) {
  const la = hslLuminance(a);
  const lb = hslLuminance(b);
  if (la === undefined || lb === undefined) return 1;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Frame palette tokens for a light scheme drawn with a dark frame: the frame
 * copies come from the dark scheme, the content copies from the light one.
 * As in the Studio schemes, the frame's selected accent is filled with the
 * dark scheme's strong accent, and text on it takes whichever of the dark
 * background or foreground reads better.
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
  const accent = darkColors.aps1;
  if (accent !== undefined) {
    tokens.faps3 = accent;
    const candidates = [darkColors.bgs1, darkColors.fgs1].filter(
      (value) => value !== undefined
    );
    const onAccent = candidates.reduce(
      (best, value) =>
        contrastRatio(value, accent) > contrastRatio(best, accent) ? value : best,
      candidates[0]
    );
    if (onAccent !== undefined) tokens.fonaps3 = onAccent;
  }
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
