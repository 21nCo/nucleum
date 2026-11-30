import { describe, expect, it } from "vitest";
import { AppStyle } from "@21n/theme/app-style";
import { FrameTone } from "@21n/theme/frame-tone";
import { Theme } from "@21n/theme/appearance.type";
import {
  resolveAppearanceProfiles,
  resolveApplyProfilePatch
} from "@nucleum/shared-state/appearance/appearance-profiles";
import { seedUserPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import type {
  AppearanceProfileSettings,
  StoredAppearanceProfile
} from "@nucleum/shared-state/preferences/user-preferences.type";

const seedAppearance = seedUserPreferences.appearance;

/** A profile saved before dark mode had its own settings and frame tones. */
const oldShape = {
  name: "Before dark mode settings",
  createdAt: 1,
  settings: {
    isSyncWithSystem: false,
    lightColorSchemeId: String(seedAppearance.lightColorSchemeId),
    darkColorSchemeId: String(seedAppearance.darkColorSchemeId),
    userThemeSetting: Theme.DARK,
    typeface: "Sen",
    appStyle: AppStyle.Boxed
  } as unknown as AppearanceProfileSettings
} satisfies StoredAppearanceProfile;

const current = {
  ...seedAppearance,
  darkTypeface: "Inter",
  darkAppStyle: AppStyle.Boxed,
  frameTone: FrameTone.Dark
};

describe("applying a profile saved before dark mode settings existed", () => {
  it("applies the defaults of the fields it lacks, through the stored profiles", () => {
    const [profile] = resolveAppearanceProfiles({
      appearanceProfiles: { old: oldShape }
    }).filter((entry) => !entry.isBuiltIn);
    const patch = resolveApplyProfilePatch({ appearance: current }, profile);
    expect(patch.appearance).toMatchObject({
      typeface: "Sen",
      darkTypeface: null,
      darkAppStyle: null,
      frameTone: FrameTone.Match
    });
  });

  it("applies the same defaults when given the stored profile as it is", () => {
    const patch = resolveApplyProfilePatch(
      { appearance: current },
      { id: "old", name: oldShape.name, settings: oldShape.settings, isBuiltIn: false }
    );
    expect(patch.appearance).toMatchObject({
      darkTypeface: null,
      darkAppStyle: null,
      frameTone: FrameTone.Match
    });
  });
});
