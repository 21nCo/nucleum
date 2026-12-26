import { writable } from "svelte/store";
import {
  isFeaturedTypeface,
  quoteTypeface
} from "@nucleum/shared-state/appearance/typeface";

/** A source of installed family names. Desktop hosts can supply a native source. */
export interface DeviceFontSource {
  listFamilies(): Promise<readonly string[]>;
}

type LocalFontWindow = Window & {
  queryLocalFonts?: () => Promise<readonly { family: string }[]>;
};

const families = writable<readonly string[] | undefined>(undefined);

/** The opted-in list is shared by the light and dark pickers for this page only. */
export const deviceFontFamilies = { subscribe: families.subscribe };

/** Hides the device group when the browser cannot request installed fonts. */
export function resolveWebDeviceFontSource(
  browser: LocalFontWindow | undefined
): DeviceFontSource | undefined {
  const query = browser?.queryLocalFonts;
  if (!browser?.isSecureContext || typeof query !== "function") return;

  return {
    async listFamilies() {
      return (await query.call(browser)).map((face) => face.family);
    }
  };
}

/** Keeps only distinct family names in memory. The picker calls this on click. */
export async function showDeviceFonts(source: DeviceFontSource): Promise<void> {
  const names = new Map<string, string>();
  for (const candidate of await source.listFamilies()) {
    const name = candidate.trim();
    const key = name.toLowerCase();
    if (name && !isFeaturedTypeface(name) && !names.has(key)) {
      names.set(key, name);
    }
  }
  families.set([...names.values()].sort((a, b) => a.localeCompare(b)));
}

/** Checks only the selected family without requesting access to the installed list. */
export function isDeviceTypefaceAvailable(family: string): boolean {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return false;

  const sample = "mmmmmmmmWWWWiiii0123456789";
  return ["monospace", "serif", "sans-serif"].some((fallback) => {
    context.font = `48px ${fallback}`;
    const fallbackWidth = context.measureText(sample).width;
    context.font = `48px ${quoteTypeface(family)}, ${fallback}`;
    return context.measureText(sample).width !== fallbackWidth;
  });
}
