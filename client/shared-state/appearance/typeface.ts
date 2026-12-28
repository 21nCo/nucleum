import { DEFAULT_TYPEFACE } from "./appearance-mode";

/** The font families bundled or loaded by the application. */
export const featuredTypefaces = [
  "Albert Sans",
  "AR One Sans",
  "Arvo",
  "Cabin",
  "Comic Neue",
  "Didact Gothic",
  "DM Sans",
  "Figtree",
  "Fredoka",
  "Funnel Sans",
  "Geist",
  "Hanken Grotesk",
  "Host Grotesk",
  "IBM Plex Sans",
  "Inter",
  "Lexend",
  "Manrope",
  "Maven Pro",
  "Montserrat",
  "Noto Sans",
  "Nunito",
  "Onest",
  "Outfit",
  "Oxygen",
  "Parkinsans",
  "Plus Jakarta Sans",
  "Poppins",
  "Quicksand",
  "Questrial",
  "Recursive",
  "Red Hat Text",
  "Rubik",
  "Sen",
  "Sora",
  "Space Grotesk",
  "Teachers",
  DEFAULT_TYPEFACE,
  "Urbanist",
  "Varela",
  "Varela Round"
] as const;

const featuredNames = new Set<string>(
  featuredTypefaces.map((family) => family.toLowerCase())
);

/** Whether the app supplies the family independently of the installed fonts. */
export function isFeaturedTypeface(family: string): boolean {
  return featuredNames.has(family.toLowerCase());
}

/** Quotes one family as a CSS string, including names with punctuation. */
export function quoteTypeface(family: string): string {
  return `"${family.replace(/[\x00-\x1f\x7f"\\]/g, (character) =>
    `\\${character.charCodeAt(0).toString(16)} `
  )}"`;
}

/** The featured stack that stands in for a device font, also in print. */
export const featuredFallbackStack = `${quoteTypeface(DEFAULT_TYPEFACE)}, system-ui, sans-serif`;

/** Builds the device font stack. CSS skips the first family if it is absent. */
export function resolveDeviceTypefaceStack(family: string): string {
  return `${quoteTypeface(family)}, ${featuredFallbackStack}`;
}
