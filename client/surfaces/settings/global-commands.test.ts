import { render, screen } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Action } from "@nucleum/client/config/action.enum";
import { AppStyle } from "@21n/theme/app-style";
import { Theme } from "@21n/theme/appearance.type";
import type {
  AppearanceProfile,
  AppearanceProfilesState
} from "@nucleum/shared-state/appearance/appearance-profiles";

const mocks = vi.hoisted(() => {
  const { writable } = require("svelte/store") as typeof import("svelte/store");
  return {
    appearanceProfiles: writable<AppearanceProfilesState>({
      profiles: [],
      applied: undefined,
      isModified: false
    }),
    applyAppearanceProfile: vi.fn()
  };
});

vi.mock("@nucleum/shared-state/appearance/appearance-profiles", () => ({
  appearanceProfiles: mocks.appearanceProfiles,
  applyAppearanceProfile: mocks.applyAppearanceProfile
}));
vi.mock("@nucleum/surfaces/settings/DataSettings.svelte", () => ({
  default: {}
}));
vi.mock("@nucleum/surfaces/settings/sync/OfflineStatusModal.svelte", () => ({
  default: {}
}));

import { settingsCommands } from "./global-commands";
import AppearanceProfileSearchResultItem from "./appearance/AppearanceProfileSearchResultItem.svelte";

const defaultProfile: AppearanceProfile = {
  id: "builtin:default",
  name: "Default",
  settings: {
    isSyncWithSystem: true,
    lightColorSchemeId: "1",
    darkColorSchemeId: "2",
    userThemeSetting: Theme.LIGHT,
    appStyle: AppStyle.Boxed,
    typeface: "Sen"
  },
  isBuiltIn: true
};

const nightProfile: AppearanceProfile = {
  id: "night",
  name: "Night",
  settings: {
    ...defaultProfile.settings,
    isSyncWithSystem: false,
    userThemeSetting: Theme.DARK,
    appStyle: AppStyle.Rounded
  },
  isBuiltIn: false,
  createdAt: 1
};

describe("settingsCommands.switch_appearance_profile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.appearanceProfiles.set({
      profiles: [defaultProfile, nightProfile],
      applied: nightProfile,
      isModified: true
    });
  });

  it("uses the Action enum id and marks only the applied profile in search results", async () => {
    const command = settingsCommands.switch_appearance_profile;
    expect(command.action).toBe(Action.SWITCH_APPEARANCE_PROFILE);
    expect(command.searchActionParams.searchResultComponent).toBe(
      AppearanceProfileSearchResultItem
    );

    const all = await command.searchActionParams.searchCallback("");
    expect(
      all.map((item) => ({
        id: item.id,
        label: item.label,
        isApplied: item.isApplied
      }))
    ).toEqual([
      { id: "builtin:default", label: "Default", isApplied: false },
      { id: "night", label: "Night", isApplied: true }
    ]);

    const filtered = await command.searchActionParams.searchCallback("  nig ");
    expect(filtered.map((item) => item.id)).toEqual(["night"]);
  });

  it("ignores choosing the already applied profile and applies a different profile", () => {
    const command = settingsCommands.switch_appearance_profile;

    command.searchActionParams.callback(nightProfile);
    expect(mocks.applyAppearanceProfile).not.toHaveBeenCalled();

    command.searchActionParams.callback(defaultProfile);
    expect(mocks.applyAppearanceProfile).toHaveBeenCalledTimes(1);
    expect(mocks.applyAppearanceProfile).toHaveBeenCalledWith(
      "builtin:default"
    );
  });

  it("renders the Applied badge only on the applied profile result item", async () => {
    const { rerender } = render(AppearanceProfileSearchResultItem, {
      item: { ...nightProfile, label: nightProfile.name, isApplied: true }
    });
    expect(screen.getByText("Night")).toBeTruthy();
    expect(screen.getByText("Applied")).toBeTruthy();
    expect(
      screen
        .getByTestId("appearance-profile-command-result")
        .getAttribute("data-applied")
    ).toBe("true");

    await rerender({
      item: { ...defaultProfile, label: defaultProfile.name, isApplied: false }
    });
    expect(screen.getByText("Default")).toBeTruthy();
    expect(screen.queryByText("Applied")).toBeNull();
    expect(
      screen
        .getByTestId("appearance-profile-command-result")
        .getAttribute("data-applied")
    ).toBe("false");
  });
});
