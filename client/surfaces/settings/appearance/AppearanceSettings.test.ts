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

import appearance from "@nucleum/shared-state/appearance/appearance.store";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import AppearanceSettings from "./AppearanceSettings.svelte";

const redDark = "colorscheme:clean_tidyred_dark";
const redLight = "colorscheme:clean_tidyred_light";
const blueDark = "colorscheme:clean_tidyblue_dark";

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

describe("AppearanceSettings switch for separate dark mode settings", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="popovers"></div>';
  });

  it("applies the dark scheme's family when the light id is unknown", async () => {
    appearance.update((a) => ({
      ...a,
      lightColorSchemeId: "colorscheme:unknown_light",
      darkColorSchemeId: redDark
    }));
    const view = render(AppearanceSettings);
    await flush();
    expect(perModeSwitch().checked).toBe(true);
    expect(screen.queryByTestId("color-scheme-family-picker")).toBeNull();

    await fireEvent.click(perModeSwitch());
    await flush();
    expect(get(appearance).lightColorSchemeId).toBe(redLight);
    expect(get(appearance).darkColorSchemeId).toBe(redDark);
    expect(perModeSwitch().checked).toBe(false);
    const picker = screen.getByTestId("color-scheme-family-picker");
    expect(picker.textContent).toContain("Red");
    expect(
      picker.querySelector(`[data-scheme-swatch="${redDark}"]`)
    ).not.toBeNull();
    expect(screen.queryByTestId("color-scheme-light-picker")).toBeNull();

    view.unmount();
    render(AppearanceSettings);
    await flush();
    expect(perModeSwitch().checked).toBe(false);
    expect(
      screen.getByTestId("color-scheme-family-picker").textContent
    ).toContain("Red");
  });

  it("falls back to Default when neither scheme is in a family", async () => {
    appearance.update((a) => ({
      ...a,
      lightColorSchemeId: "colorscheme:unknown_light",
      darkColorSchemeId: "colorscheme:unknown_dark"
    }));
    render(AppearanceSettings);
    await flush();
    expect(perModeSwitch().checked).toBe(true);

    await fireEvent.click(perModeSwitch());
    await flush();
    expect(perModeSwitch().checked).toBe(false);
    expect(
      screen.getByTestId("color-scheme-family-picker").textContent
    ).toContain("Default");
  });
});

describe("AppearanceSettings follows saved dark mode settings", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="popovers"></div>';
    appearance.setDarkAppStyle(null);
    userPreferences.setAppearance({ darkTypeface: null });
    appearance.update((a) => ({
      ...a,
      lightColorSchemeId: redLight,
      darkColorSchemeId: redDark
    }));
  });

  it("shows separate light and dark settings when a mixed pair is applied while open", async () => {
    render(AppearanceSettings);
    await flush();
    expect(perModeSwitch().checked).toBe(false);
    expect(screen.getByTestId("color-scheme-family-picker")).not.toBeNull();

    appearance.update((a) => ({ ...a, darkColorSchemeId: blueDark }));
    await flush();
    expect(perModeSwitch().checked).toBe(true);
    expect(screen.queryByTestId("color-scheme-family-picker")).toBeNull();
  });

  it("keeps the switch on after turning it on while both modes match", async () => {
    render(AppearanceSettings);
    await flush();
    expect(perModeSwitch().checked).toBe(false);

    await fireEvent.click(perModeSwitch());
    await flush();
    expect(perModeSwitch().checked).toBe(true);
    expect(screen.queryByTestId("color-scheme-family-picker")).toBeNull();

    await fireEvent.click(perModeSwitch());
    await flush();
    expect(perModeSwitch().checked).toBe(false);
    expect(screen.getByTestId("color-scheme-family-picker")).not.toBeNull();
  });

  it("turns off when an applied profile clears dark mode's own settings", async () => {
    render(AppearanceSettings);
    await flush();
    await fireEvent.click(perModeSwitch());
    await flush();
    expect(perModeSwitch().checked).toBe(true);

    appearance.setDarkAppStyle(null);
    userPreferences.setAppearance({ darkTypeface: null });
    await flush();
    expect(perModeSwitch().checked).toBe(false);
    expect(screen.getByTestId("color-scheme-family-picker")).not.toBeNull();
  });

  it("cancels a pending dark pick when turning off separate dark settings", async () => {
    render(AppearanceSettings);
    await flush();
    await fireEvent.click(perModeSwitch());
    await flush();
    const light = { family: "Sora" };
    appearance.setPendingTypeface("typeface", light);
    appearance.setPendingTypeface("darkTypeface", { family: "Lexend" });

    try {
      await fireEvent.click(perModeSwitch());
      await flush();
      expect(perModeSwitch().checked).toBe(false);
      expect(userPreferences.get().appearance.darkTypeface).toBeNull();
      expect(get(appearance).pendingTypefaces?.darkTypeface).toBeUndefined();
      expect(get(appearance).pendingTypefaces?.typeface).toBe(light);
    } finally {
      appearance.update((state) => ({ ...state, pendingTypefaces: undefined }));
    }
  });
});
