import "../../../../tests/fixtures/match-media";
import { render } from "@testing-library/svelte";
import { createRawSnippet, tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Theme } from "@21n/theme/appearance.type";
import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
import { prepareTypeface } from "./font-loader";
import ThemeLayer from "./ThemeLayer.svelte";

const { appLoadingState, appearance, preferences, view } = await vi.hoisted(async () => {
  const { writable } = await import("svelte/store");
  const { default: schemes } = await import("@21n/theme/colorschemes.json");
  return {
    appLoadingState: writable({ isBaseLoaded: true, isLocalLoaded: true }),
    appearance: writable<{ theme?: Theme; colorScheme: (typeof schemes)[number] }>({
      colorScheme: schemes[0]
    }),
    preferences: writable({
      appearance: { typeface: "Sora", darkTypeface: "Lexend" }
    }),
    view: writable({ scale: 0, isPortrait: false })
  };
});

vi.mock("@nucleum/shared-state/app-context/app.store", () => ({
  appLoadingState
}));

vi.mock("@nucleum/shared-state/appearance/appearance.store", () => ({
  default: {
    subscribe: appearance.subscribe,
    setSystemTheme: (isDark: boolean) =>
      setTheme(isDark ? Theme.DARK : Theme.LIGHT)
  },
  fallBackTypefaceString: "sans-serif"
}));

vi.mock("@nucleum/shared-state/preferences/user-preferences.store", () => ({
  userPreferences: { subscribe: preferences.subscribe }
}));

vi.mock("@21n/ui/environment/view.store", () => ({ default: view }));

vi.mock("@21n/fonts", () => ({}));
vi.mock("@21n/fonts/styles.css", () => ({}));
vi.mock("@fontsource-variable/hanken-grotesk", () => ({}));
vi.mock("@fontsource-variable/sen", () => ({}));

vi.mock("./font-loader", async (importOriginal) => ({
  ...await importOriginal<typeof import("./font-loader")>(),
  prepareTypeface: vi.fn()
}));

const fallback = "system-ui, sans-serif";

function setTheme(theme: Theme) {
  appearance.update((state) => ({ ...state, theme }));
}

function pendingTypeface() {
  let resolve!: (ready: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  vi.mocked(prepareTypeface).mockReturnValueOnce(promise);
  return resolve;
}

function appFont() {
  return document.documentElement.style.getPropertyValue("--fontFamily-sans-0");
}

async function renderTheme() {
  const { container } = render(ThemeLayer);
  await tick();
  return container.querySelector<HTMLElement>("#ntheme")!;
}

describe("app typeface loading", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    appLoadingState.set({ isBaseLoaded: true, isLocalLoaded: true });
    setTheme(Theme.LIGHT);
    preferences.set({ appearance: { typeface: "Sora", darkTypeface: "Lexend" } });
    vi.mocked(prepareTypeface).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.style.removeProperty("--fontFamily-sans-0");
    document.documentElement.style.removeProperty("font-size");
  });

  it("waits for the saved font at the first app view if the bootstrap font was already applied", async () => {
    appLoadingState.set({ isBaseLoaded: false, isLocalLoaded: false });
    vi.mocked(prepareTypeface).mockResolvedValueOnce(true);
    vi.mocked(prepareTypeface).mockResolvedValueOnce(true);
    const finish = pendingTypeface();
    const theme = await renderTheme();
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe("Sora, sans-serif");

    setTheme(Theme.DARK);
    await vi.advanceTimersByTimeAsync(500);
    expect(theme.classList.contains("opacity-0")).toBe(false);
    appLoadingState.set({ isBaseLoaded: true, isLocalLoaded: true });
    await vi.advanceTimersByTimeAsync(299);
    expect(theme.classList.contains("opacity-0")).toBe(true);
    finish(true);
    await tick();
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe("Lexend, sans-serif");
  });

  it("prepares the bundled default only when the app is ready to show it", async () => {
    preferences.set({
      appearance: { typeface: DEFAULT_TYPEFACE, darkTypeface: DEFAULT_TYPEFACE }
    });
    appLoadingState.set({ isBaseLoaded: false, isLocalLoaded: false });
    vi.mocked(prepareTypeface).mockResolvedValue(true);
    const theme = await renderTheme();
    expect(appFont()).toBe(`${DEFAULT_TYPEFACE}, sans-serif`);
    expect(prepareTypeface).not.toHaveBeenCalled();

    appLoadingState.set({ isBaseLoaded: true, isLocalLoaded: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(prepareTypeface).toHaveBeenCalledOnce();
    expect(appFont()).toBe(`${DEFAULT_TYPEFACE}, sans-serif`);
    expect(theme.classList.contains("opacity-0")).toBe(false);
  });

  it("shows the startup fallback after 300 ms and applies a later successful download", async () => {
    const finish = pendingTypeface();
    const theme = await renderTheme();

    await vi.advanceTimersByTimeAsync(299);
    expect(theme.classList.contains("opacity-0")).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe(fallback);

    await vi.advanceTimersByTimeAsync(2000);
    expect(prepareTypeface).toHaveBeenCalledExactlyOnceWith(
      "Sora",
      expect.any(AbortSignal),
      expect.any(Function),
      true,
      { root: expect.any(Function), startupWindow: expect.any(AbortSignal) }
    );
    finish(true);
    await tick();
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe("Sora, sans-serif");
  });

  it("keeps first-view input focus while the font is pending", async () => {
    pendingTypeface();
    const { container } = render(ThemeLayer, {
      children: createRawSnippet(() => ({
        render: () => '<input aria-label="Task name">',
        setup: (input) => { void tick().then(() => (input as HTMLInputElement).focus()); }
      }))
    });
    await tick();
    await Promise.resolve();
    const theme = container.querySelector("#ntheme")!;
    const name = container.querySelector("input");
    expect(theme.classList.contains("opacity-0")).toBe(true);
    expect(document.activeElement).toBe(name);

    await vi.advanceTimersByTimeAsync(300);
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(document.activeElement).toBe(name);
  });

  it.each([
    ["theme", () => setTheme(Theme.DARK)],
    ["typeface", () => preferences.set({
      appearance: { typeface: "Lexend", darkTypeface: "Lexend" }
    })]
  ])("keeps the app and its current font visible during a slow %s change", async (_, change) => {
    vi.mocked(prepareTypeface).mockResolvedValueOnce(true);
    const finish = pendingTypeface();
    const theme = await renderTheme();
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe("Sora, sans-serif");

    change();
    await vi.advanceTimersByTimeAsync(3500);
    expect(prepareTypeface).toHaveBeenLastCalledWith(
      "Lexend",
      expect.any(AbortSignal),
      expect.any(Function),
      true,
      { root: expect.any(Function), startupWindow: undefined }
    );
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe("Sora, sans-serif");

    finish(true);
    await tick();
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe("Lexend, sans-serif");
  });

  it("uses the fallback when the new typeface fails", async () => {
    vi.mocked(prepareTypeface).mockResolvedValueOnce(true);
    const finish = pendingTypeface();
    const theme = await renderTheme();
    expect(appFont()).toBe("Sora, sans-serif");

    setTheme(Theme.DARK);
    await tick();
    finish(false);
    await tick();
    expect(theme.classList.contains("opacity-0")).toBe(false);
    expect(appFont()).toBe(fallback);
  });

  it("applies the still-selected typeface after a retry succeeds", async () => {
    vi.mocked(prepareTypeface).mockResolvedValueOnce(false);
    await renderTheme();
    expect(appFont()).toBe(fallback);

    vi.mocked(prepareTypeface).mock.lastCall?.[2]?.();
    await tick();
    expect(appFont()).toBe("Sora, sans-serif");
  });

  it("reserves the routed startup sampling window for the main app layer", async () => {
    vi.mocked(prepareTypeface).mockResolvedValue(true);
    await renderTheme();
    render(ThemeLayer, { isSheetContext: true });
    await tick();

    const [main, sheet] = vi.mocked(prepareTypeface).mock.calls;
    expect(main[4]?.startupWindow).toBeInstanceOf(AbortSignal);
    expect(sheet[4]?.startupWindow).toBeUndefined();
  });

  it("includes the new view's text when readiness changes after font preparation", async () => {
    appLoadingState.set({ isBaseLoaded: false, isLocalLoaded: false });
    vi.mocked(prepareTypeface).mockResolvedValue(true);
    render(ThemeLayer, {
      children: createRawSnippet(() => ({
        render: () => "<h1>&#1047;&#1072;&#1076;&#1072;&#1095;&#1072;</h1>"
      }))
    });
    await tick();
    expect(vi.mocked(prepareTypeface).mock.lastCall?.[4]?.root()).toBeUndefined();

    appLoadingState.set({ isBaseLoaded: true, isLocalLoaded: true });
    await tick();
    expect(vi.mocked(prepareTypeface).mock.lastCall?.[4]?.root()?.textContent).toContain(
      "\u0417\u0430\u0434\u0430\u0447\u0430"
    );
  });

  it.each([
    ["the app", {}, 0],
    ["the share sheet", { isSheetContext: true }, 0],
    ["the focus player window", { extensionContext: "focusplayer" }, 0],
    ["the clipper", { extensionContext: "memotron-clipper" }, 1]
  ])("asks the page for Sen as often as %s needs it", async (_, props, requests) => {
    vi.mocked(prepareTypeface).mockResolvedValue(true);
    render(ThemeLayer, props);
    render(ThemeLayer, props);
    await tick();
    const links = document.head.querySelectorAll('link[href*="family=Sen:"]');
    expect(links).toHaveLength(requests);
  });
});
