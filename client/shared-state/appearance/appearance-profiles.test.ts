import { describe, expect, it, vi } from "vitest";
import { AppStyle } from "@21n/theme/app-style";
import { FrameTone } from "@21n/theme/frame-tone";
import { Theme } from "@21n/theme/appearance.type";
import {
  applyAppearanceProfile,
  builtInAppearanceProfiles,
  isAppearanceDifferent,
  resolveAppearanceProfiles,
  resolveAppearanceProfilesState,
  resolveApplyProfilePatch,
  resolveCurrentAppearance,
  resolveDeleteProfilePatch,
  resolveSaveProfilePatch,
  snapshotAppearance
} from "./appearance-profiles";
import { seedUserPreferences, userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import type { StoredAppearanceProfile } from "@nucleum/shared-state/preferences/user-preferences.type";
import appearance from "./appearance.store";
import { get } from "svelte/store";

const seedAppearance = seedUserPreferences.appearance;

const roundedDark: StoredAppearanceProfile = {
  name: "Night",
  settings: {
    ...snapshotAppearance(seedAppearance),
    isSyncWithSystem: false,
    userThemeSetting: Theme.DARK,
    appStyle: AppStyle.Rounded,
    typeface: "Sen"
  },
  createdAt: 2
};

describe("appearance profiles", () => {
  it("discards pending font picks when applying a profile", () => {
    const modify = vi.spyOn(userPreferences, "modify").mockImplementation(() => new Promise(() => {}));
    appearance.setPendingTypeface("typeface", { family: "Sora" });
    appearance.setPendingTypeface("darkTypeface", { family: "Inter" });

    try {
      const [profile] = builtInAppearanceProfiles;
      applyAppearanceProfile(profile.id);
      expect(get(appearance).pendingTypefaces).toEqual({});
      expect(modify).toHaveBeenCalledOnce();
    } finally {
      modify.mockRestore();
      appearance.update((state) => ({ ...state, pendingTypefaces: undefined }));
    }
  });

  it("snapshots only the profile fields", () => {
    const snapshot = snapshotAppearance({
      ...seedAppearance,
      isBlurredBgForPopups: true,
      appStyle: AppStyle.Semi,
      frameTone: FrameTone.Dark
    });
    expect(snapshot).toEqual({
      isSyncWithSystem: seedAppearance.isSyncWithSystem,
      lightColorSchemeId: String(seedAppearance.lightColorSchemeId),
      darkColorSchemeId: String(seedAppearance.darkColorSchemeId),
      userThemeSetting: seedAppearance.userThemeSetting,
      typeface: seedAppearance.typeface,
      appStyle: AppStyle.Semi,
      frameTone: FrameTone.Dark,
      darkAppStyle: null,
      darkTypeface: null
    });
  });

  it("keeps dark mode's own style and font, and treats a profile without them as following light", () => {
    const snapshot = snapshotAppearance({
      ...seedAppearance,
      darkAppStyle: AppStyle.Rounded,
      darkTypeface: "Inter"
    });
    expect(snapshot.darkAppStyle).toBe(AppStyle.Rounded);
    expect(snapshot.darkTypeface).toBe("Inter");
    const { darkAppStyle: _, darkTypeface: __, ...legacy } =
      snapshotAppearance(seedAppearance);
    expect(
      isAppearanceDifferent(legacy, snapshotAppearance(seedAppearance))
    ).toBe(false);
    expect(isAppearanceDifferent(legacy, snapshot)).toBe(true);
  });

  it("reads a profile saved before the frame tone as matching the scheme", () => {
    const { frameTone: _, ...legacy } = snapshotAppearance(seedAppearance);
    expect(
      isAppearanceDifferent(legacy, snapshotAppearance(seedAppearance))
    ).toBe(false);
    expect(
      isAppearanceDifferent(legacy, {
        ...snapshotAppearance(seedAppearance),
        frameTone: FrameTone.Dark
      })
    ).toBe(true);
  });

  it("lists built-ins first, then live user profiles in creation order, skipping deleted ones", () => {
    const profiles = resolveAppearanceProfiles({
      appearanceProfiles: {
        b: roundedDark,
        a: { ...roundedDark, name: "Day", createdAt: 1 },
        gone: null
      }
    });
    expect(profiles.map((profile) => profile.name)).toEqual([
      ...builtInAppearanceProfiles.map((profile) => profile.name),
      "Day",
      "Night"
    ]);
    expect(profiles.find((profile) => profile.id === "gone")).toBeUndefined();
  });

  it("reports a profile as modified only when a profile field drifts", () => {
    const base = {
      appearanceProfiles: { night: roundedDark },
      appliedAppearanceProfileId: "night"
    };
    const current = snapshotAppearance({
      ...seedAppearance,
      ...roundedDark.settings
    });
    expect(resolveAppearanceProfilesState(base, current).isModified).toBe(
      false
    );
    expect(
      resolveAppearanceProfilesState(base, {
        ...current,
        appStyle: AppStyle.Boxed
      }).isModified
    ).toBe(true);
  });

  it("reads the shown theme and app style from the live store, not stale preferences", () => {
    const current = resolveCurrentAppearance(
      {
        isSyncWithSystem: false,
        lightColorSchemeId: String(seedAppearance.lightColorSchemeId),
        darkColorSchemeId: String(seedAppearance.darkColorSchemeId),
        userThemeSetting: Theme.DARK,
        appStyle: AppStyle.Boxed
      },
      {
        appearance: {
          ...seedAppearance,
          appStyle: AppStyle.Rounded,
          typeface: "Sen"
        }
      }
    );
    expect(current.appStyle).toBe(AppStyle.Boxed);
    expect(current.userThemeSetting).toBe(Theme.DARK);
    expect(current.typeface).toBe("Sen");
  });

  it("is never modified without an applied profile, or when it was deleted", () => {
    const current = snapshotAppearance({
      ...seedAppearance,
      appStyle: AppStyle.Rounded
    });
    expect(resolveAppearanceProfilesState({}, current).applied).toBeUndefined();
    const deleted = resolveAppearanceProfilesState(
      {
        appearanceProfiles: { night: null },
        appliedAppearanceProfileId: "night"
      },
      current
    );
    expect(deleted.applied).toBeUndefined();
    expect(deleted.isModified).toBe(false);
  });

  it("applies a profile and records it as applied in the same patch, keeping other appearance fields", () => {
    const [profile] = resolveAppearanceProfiles({
      appearanceProfiles: { night: roundedDark }
    }).filter((entry) => !entry.isBuiltIn);
    const patch = resolveApplyProfilePatch(
      { appearance: { ...seedAppearance, isBlurredBgForPopups: true } },
      profile
    );
    expect(patch.appliedAppearanceProfileId).toBe("night");
    expect(patch.appearance).toMatchObject({
      ...roundedDark.settings,
      isBlurredBgForPopups: true
    });
  });

  it("treats legacy numeric scheme ids and a missing app style as equal to their normalized form", () => {
    const { appStyle: _, ...seedSnapshot } = snapshotAppearance(seedAppearance);
    const legacySettings = {
      ...seedSnapshot,
      lightColorSchemeId: 42 as unknown as string
    };
    const expected = {
      ...seedSnapshot,
      lightColorSchemeId: "42",
      appStyle: AppStyle.Boxed
    };
    const profiles = resolveAppearanceProfiles({
      appearanceProfiles: {
        legacy: { ...roundedDark, settings: legacySettings }
      }
    });

    expect(
      profiles.find((profile) => profile.id === "legacy")?.settings
    ).toEqual(expected);
    expect(isAppearanceDifferent(legacySettings, expected)).toBe(false);
  });

  it("saves a new profile and marks it applied in one patch, keeping the other profiles", () => {
    const patch = resolveSaveProfilePatch(
      { appearanceProfiles: { night: roundedDark, gone: null } },
      "fresh",
      "  ",
      roundedDark.settings,
      5
    );
    expect(patch).toEqual({
      appearanceProfiles: {
        night: roundedDark,
        gone: null,
        fresh: {
          name: "Untitled profile",
          settings: roundedDark.settings,
          createdAt: 5
        }
      },
      appliedAppearanceProfileId: "fresh"
    });
  });

  it("deletes a profile as a tombstone and clears the applied id only when it was applied", () => {
    const preferences = {
      appearanceProfiles: { night: roundedDark, day: roundedDark },
      appliedAppearanceProfileId: "night"
    };
    expect(resolveDeleteProfilePatch(preferences, "night")).toEqual({
      appearanceProfiles: { night: null, day: roundedDark },
      appliedAppearanceProfileId: null
    });
    expect(resolveDeleteProfilePatch(preferences, "day")).toEqual({
      appearanceProfiles: { night: roundedDark, day: null }
    });
  });
});
