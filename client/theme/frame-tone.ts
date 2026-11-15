import {
  FrameTone as frameTones,
  resolveFrameTone as resolveFrameToneValue
} from "@21n/theme/frame-palette.js";

/**
 * Tone of the frame (side and top bars) in light mode. `Match` follows the
 * colour scheme; `Dark` draws it with the scheme's dark sibling's colours.
 */
export enum FrameTone {
  Match = "match",
  Dark = "dark"
}

/** Narrows a stored value to a known frame tone, falling back to match. */
export function resolveFrameTone(value: unknown): FrameTone {
  return resolveFrameToneValue(value) === frameTones.Dark
    ? FrameTone.Dark
    : FrameTone.Match;
}
