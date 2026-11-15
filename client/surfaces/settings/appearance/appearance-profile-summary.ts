import { AppStyle } from "@21n/theme/app-style";

/** Display names of the app styles, as the Appearance settings label them. */
export const APP_STYLE_LABELS: Record<AppStyle, string> = {
  [AppStyle.Boxed]: "Boxed",
  [AppStyle.Semi]: "Semi-rounded",
  [AppStyle.Rounded]: "Rounded"
};

function capitalise(label: string) {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function pairLabel(light?: string, dark?: string) {
  return light && dark && light !== dark ? `${light} / ${dark}` : (light ?? dark);
}

/**
 * Summarises an appearance profile for its card: the colour scheme, the shape
 * and the typeface, joined with a middle dot. Each part is one name when light
 * and dark mode share it, otherwise "Light / Dark". Missing parts are left out.
 */
export function resolveAppearanceProfileSummary(parts: {
  lightLabel?: string;
  darkLabel?: string;
  appStyle?: AppStyle;
  darkAppStyle?: AppStyle | null;
  typeface?: string;
  darkTypeface?: string | null;
}): string {
  const light = parts.lightLabel ? capitalise(parts.lightLabel) : undefined;
  const dark = parts.darkLabel ? capitalise(parts.darkLabel) : undefined;
  const style = parts.appStyle ? APP_STYLE_LABELS[parts.appStyle] : undefined;
  const darkStyle = parts.darkAppStyle
    ? APP_STYLE_LABELS[parts.darkAppStyle]
    : style;
  return [
    pairLabel(light, dark),
    pairLabel(style, darkStyle),
    pairLabel(parts.typeface, parts.darkTypeface ?? parts.typeface)
  ]
    .filter(Boolean)
    .join(" · ");
}
