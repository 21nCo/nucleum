import { avatarIconText } from "@21n/ui/elements/avatarPicker/avatar-code";
import { LEGACY_MATERIAL_ICONS } from "@21n/ui/elements/avatarPicker/legacy-material-icons";
import { isPhosphorName } from "@21n/ui/elements/avatarPicker/phosphor-data";

/** The icon set new icon avatars are stored with. */
export const PHOSPHOR_ICON_SET = "ph";

/** How an icon avatar is drawn: a Phosphor icon, or Material font text. */
export type ResolvedIconAvatar =
  | { kind: "phosphor"; name: string }
  | { kind: "material"; text: string };

let phosphorByCodePoint: Map<number, string> | undefined;
let phosphorByMaterialName: Map<string, string> | undefined;
let codePointByPhosphor: Map<string, number> | undefined;

function legacyLookups() {
  if (!phosphorByCodePoint || !phosphorByMaterialName || !codePointByPhosphor) {
    phosphorByCodePoint = new Map();
    phosphorByMaterialName = new Map();
    codePointByPhosphor = new Map();
    for (const [phosphor, hex, ...names] of LEGACY_MATERIAL_ICONS) {
      const codePoint = parseInt(hex, 16);
      phosphorByCodePoint.set(codePoint, phosphor);
      if (!codePointByPhosphor.has(phosphor)) {
        codePointByPhosphor.set(phosphor, codePoint);
      }
      for (const name of names) phosphorByMaterialName.set(name, phosphor);
    }
  }
  return { phosphorByCodePoint, phosphorByMaterialName, codePointByPhosphor };
}

/**
 * Decides how to draw an icon avatar. Phosphor picks draw their icon. A
 * Material pick from an older client draws its mapped Phosphor icon, and
 * only an unmapped one falls back to Material font text.
 */
export function resolveIconAvatar(avatar: unknown): ResolvedIconAvatar | undefined {
  if (!avatar || typeof avatar !== "object") return undefined;
  const { set, name, code } = avatar as {
    set?: unknown;
    name?: unknown;
    code?: unknown;
  };
  if (set === PHOSPHOR_ICON_SET && isPhosphorName(name)) {
    return { kind: "phosphor", name };
  }
  const text = avatarIconText(code);
  if (!text) return undefined;
  const lookups = legacyLookups();
  const chars = [...text];
  const mapped =
    chars.length === 1
      ? lookups.phosphorByCodePoint.get(chars[0].codePointAt(0)!)
      : lookups.phosphorByMaterialName.get(text);
  return mapped ? { kind: "phosphor", name: mapped } : { kind: "material", text };
}

/**
 * The Material code an older client can still draw for a Phosphor pick, when
 * the legacy map has one for it.
 */
export function legacyMaterialCode(phosphorName: string): string | undefined {
  const codePoint = legacyLookups().codePointByPhosphor.get(phosphorName);
  return codePoint === undefined
    ? undefined
    : `&#X${codePoint.toString(16).toUpperCase()}`;
}
