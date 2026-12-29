import { fireEvent, render, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const merge = vi.hoisted(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {}
  }));
  return vi.fn<() => Promise<{ ok: boolean }>>();
});

vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const override = <T extends object>(target: T, name: keyof T, value: unknown) =>
    new Proxy(target, { get: (object, key) => key === name ? value : Reflect.get(object, key) });
  const kv = override(original.datafn.kv, "merge", merge);
  return { ...original, datafn: override(original.datafn, "kv", kv) };
});

vi.mock("@nucleum/shell/layers/themeLayer/font-loader", () => ({
  keepPickedTypeface: vi.fn(),
  requestTypeface: vi.fn()
}));
vi.mock("./AppearanceProfiles.svelte", () => ({ default: () => {} }));
vi.mock("./InterfaceSettings.svelte", () => ({ default: () => {} }));

import appearance from "@nucleum/shared-state/appearance/appearance.store";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import AppearanceSettings from "./AppearanceSettings.svelte";

async function openDarkMode() {
  await fireEvent.click(screen.getByText("Dark mode"));
  await screen.findByTestId("color-scheme-dark-picker");
}

beforeEach(() => {
  document.body.innerHTML = '<div id="popovers"></div>';
  merge.mockResolvedValue({ ok: true });
  appearance.setDarkAppStyle(null);
  appearance.update((state) => ({
    ...state,
    pendingTypefaces: undefined,
    lightColorSchemeId: "colorscheme:clean_tidyred_light",
    darkColorSchemeId: "colorscheme:clean_tidyblue_dark"
  }));
  userPreferences.setAppearance({ typeface: "Inter", darkTypeface: null });
});

afterEach(() => merge.mockReset());

it.each([
  ["is saved", { ok: true }, "Sora"],
  ["is refused", { ok: false }, "Inter"]
])("keeps the last saved light font in the dark picker until the light pick %s", async (_name, result, kept) => {
  render(AppearanceSettings);
  await fireEvent.click(await screen.findByRole("button", { name: "Font: Inter" }));
  let finish!: (result: { ok: boolean }) => void;
  merge.mockClear();
  merge.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await fireEvent.click(await screen.findByRole("button", { name: "Sora" }));
  await vi.waitFor(() => expect(merge).toHaveBeenCalledOnce());
  expect(userPreferences.get().appearance.typeface).toBe("Sora");

  await openDarkMode();
  await fireEvent.click(screen.getByRole("button", { name: "Font: Inter" }));
  expect(await screen.findByRole("button", { name: "Inter, selected" })).toBeTruthy();

  finish(result);
  await vi.waitFor(() => expect(get(appearance).pendingTypefaces?.typeface).toBeUndefined());
  expect(await screen.findByRole("button", { name: `Font: ${kept}` })).toBeTruthy();
  expect(await screen.findByRole("button", { name: `${kept}, selected` })).toBeTruthy();
});

it("keeps a dark font of its own while a light pick is being saved", async () => {
  userPreferences.setAppearance({ typeface: "Sora", darkTypeface: "Lexend" });
  appearance.setPendingTypeface("typeface", { family: "Sora", saved: { family: "Inter" } });
  render(AppearanceSettings);
  await openDarkMode();
  expect(screen.getByRole("button", { name: "Font: Lexend" })).toBeTruthy();
});
