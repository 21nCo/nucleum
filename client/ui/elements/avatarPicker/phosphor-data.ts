/** The icon set new icon avatars are stored with. */
export const PHOSPHOR_ICON_SET = "ph";

/** Phosphor weights the icon picker offers: outline, and solid for "Fill". */
export const PHOSPHOR_PICKER_WEIGHTS = ["regular", "fill"] as const;

export type PhosphorPickerWeight = (typeof PHOSPHOR_PICKER_WEIGHTS)[number];

/** Phosphor icon names are lowercase words joined by hyphens. */
const PHOSPHOR_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isPhosphorName(name: unknown): name is string {
  return typeof name === "string" && PHOSPHOR_NAME.test(name);
}

/** The data chunk an icon's body lives in: its name's first character. */
export function phosphorChunkKey(name: string): string {
  const first = name.charAt(0);
  return first >= "a" && first <= "z" ? first : "0";
}
