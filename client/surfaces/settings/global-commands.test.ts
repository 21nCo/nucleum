import { render, screen, within } from "@testing-library/svelte";
import { tick } from "svelte";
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

  it("uses the Action enum id and lists the profiles matching the search", async () => {
    const command = settingsCommands.switch_appearance_profile;
    expect(command.action).toBe(Action.SWITCH_APPEARANCE_PROFILE);
    expect(command.searchActionParams.searchResultComponent).toBe(
      AppearanceProfileSearchResultItem
    );

    const all = await command.searchActionParams.searchCallback("");
    expect(all.map((item) => ({ id: item.id, label: item.label }))).toEqual([
      { id: "builtin:default", label: "Default" },
      { id: "night", label: "Night" }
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

  it("moves the Applied badge when the applied profile changes while results are open", async () => {
    for (const profile of [defaultProfile, nightProfile]) {
      render(AppearanceProfileSearchResultItem, {
        item: { ...profile, label: profile.name }
      });
    }
    const [defaultRow, nightRow] = screen.getAllByTestId(
      "appearance-profile-command-result"
    );
    expect(within(defaultRow).getAllByText("Default").length).toBeGreaterThan(
      0
    );
    expect(within(defaultRow).queryByText("Applied")).toBeNull();
    expect(defaultRow.getAttribute("data-applied")).toBe("false");
    expect(within(nightRow).getAllByText("Night").length).toBeGreaterThan(0);
    expect(within(nightRow).getByText("Applied")).toBeTruthy();
    expect(nightRow.getAttribute("data-applied")).toBe("true");

    mocks.appearanceProfiles.set({
      profiles: [defaultProfile, nightProfile],
      applied: defaultProfile,
      isModified: false
    });
    await tick();
    expect(within(nightRow).queryByText("Applied")).toBeNull();
    expect(nightRow.getAttribute("data-applied")).toBe("false");
    expect(within(defaultRow).getByText("Applied")).toBeTruthy();
    expect(defaultRow.getAttribute("data-applied")).toBe("true");
  });
});
