import { fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});

vi.mock("@21n/theme/colorschemes.json", async (importOriginal) => {
  const original = await importOriginal<{ default: { id: string }[] }>();
  return {
    default: original.default.filter(
      (scheme) => scheme.id !== "colorscheme:clean_tidyred_dark"
    )
  };
});
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() }
}));
vi.mock(
  "@nucleum/surfaces/settings/appearance/AppearanceProfiles.svelte",
  () => ({ default: () => {} })
);
vi.mock(
  "@nucleum/surfaces/settings/appearance/TypefaceSelector.svelte",
  () => ({ default: () => {} })
);
vi.mock(
  "@nucleum/surfaces/settings/appearance/AppStyleSelector.svelte",
  () => ({ default: () => {} })
);
vi.mock(
  "@nucleum/surfaces/settings/appearance/InterfaceSettings.svelte",
  () => ({ default: () => {} })
);

import type { ColorScheme } from "@21n/theme/appearance.type";
import colorSchemes from "@21n/theme/colorschemes.json";
import { resolveColorSchemeFamilies } from "@21n/theme/colorscheme-catalog";
import appearance from "@nucleum/shared-state/appearance/appearance.store";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import AppearanceSettings from "./AppearanceSettings.svelte";

const redLight = "colorscheme:clean_tidyred_light";
const blueLight = "colorscheme:clean_tidyblue_light";
const blueDark = "colorscheme:clean_tidyblue_dark";
const oxideDark = "colorscheme:clean_tidyoxide_dark";

async function flush() {
  for (let i = 0; i < 3; i++) {
    await tick();
    await Promise.resolve();
  }
}

function perModeSwitch() {
  return screen
    .getByTestId("toggle-per-mode-appearance")
    .querySelector('input[type="checkbox"]') as HTMLInputElement;
}

function pair() {
  const { lightColorSchemeId, darkColorSchemeId } = get(appearance);
  return [lightColorSchemeId, darkColorSchemeId];
}

async function startWith(lightId: string, darkId: string) {
  appearance.setDarkAppStyle(null);
  userPreferences.setAppearance({ darkTypeface: null });
  appearance.update((a) => ({
    ...a,
    lightColorSchemeId: lightId,
    darkColorSchemeId: darkId
  }));
  const view = render(AppearanceSettings);
  await flush();
  return view;
}

describe("AppearanceSettings dark mode switch round trip", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="popovers"></div>';
  });

  it("keeps the Blue pair when the switch is turned on and off", async () => {
    await startWith(blueLight, blueDark);
    expect(perModeSwitch().checked).toBe(false);
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(perModeSwitch().checked).toBe(true);
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(pair()).toEqual([blueLight, blueDark]);
    expect(perModeSwitch().checked).toBe(false);
    expect(
      screen.getByTestId("color-scheme-family-picker").textContent
    ).toContain("Blue");
  });

  it("keeps the Default pair when the switch is turned on and off", async () => {
    await startWith(blueLight, oxideDark);
    await fireEvent.click(perModeSwitch());
    await flush();
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(pair()).toEqual([blueLight, oxideDark]);
    expect(
      screen.getByTestId("color-scheme-family-picker").textContent
    ).toContain("Default");
  });

  it("keeps a family picked while the switch was on", async () => {
    await startWith(blueLight, blueDark);
    await fireEvent.click(perModeSwitch());
    await flush();
    appearance.setColorSchemePair(undefined, oxideDark);
    await flush();
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(pair()).toEqual([blueLight, oxideDark]);
    expect(
      screen.getByTestId("color-scheme-family-picker").textContent
    ).toContain("Default");
  });

  it("keeps the schemes of a profile applied while the switch was on", async () => {
    await startWith(blueLight, blueDark);
    await fireEvent.click(perModeSwitch());
    await flush();
    appearance.update((a) => ({
      ...a,
      lightColorSchemeId: blueLight,
      darkColorSchemeId: oxideDark
    }));
    userPreferences.setAppearance({ darkTypeface: "Sen" });
    await flush();
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(pair()).toEqual([blueLight, oxideDark]);
  });

  it("follows the light scheme's family when the schemes picked while on are mixed", async () => {
    await startWith(blueLight, oxideDark);
    await fireEvent.click(perModeSwitch());
    await flush();
    appearance.setColorSchemePair(undefined, blueDark);
    appearance.setColorSchemePair(redLight, undefined);
    await flush();
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(perModeSwitch().checked).toBe(false);
    expect(pair()).toEqual([blueLight, blueDark]);
  });

  it("shows a light-only family as the light picker's choice", async () => {
    await startWith(redLight, blueDark);
    expect(perModeSwitch().checked).toBe(true);
    await fireEvent.click(screen.getByRole("tab", { name: "Light mode" }));
    await flush();
    expect(
      screen.getByTestId("color-scheme-light-picker").textContent
    ).toContain("Red");
  });

  it("starts dark mode with the font light mode uses", async () => {
    userPreferences.setAppearance({ typeface: undefined });
    await startWith(blueLight, blueDark);
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(get(userPreferences).appearance.darkTypeface).toBe(
      "Twenty One Native"
    );
  });
});
