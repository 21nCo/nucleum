import { render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import ThemeLayer from "./ThemeLayer.svelte";

vi.mock("@21n/fonts", () => ({}));
vi.mock("@21n/fonts/styles.css", () => ({}));
vi.mock("@fontsource-variable/space-grotesk", () => ({}));
vi.mock("@fontsource-variable/hanken-grotesk", () => ({}));
vi.mock("@fontsource-variable/sen", () => ({}));
vi.mock("@fontsource/noto-color-emoji", () => ({}));

/** The page's font stack as the browser resolves it at the document root. */
function pageFont() {
  return getComputedStyle(document.documentElement).getPropertyValue(
    "--fontFamily-sans-0"
  );
}

/** The document as session replay sees it, without the blocked elements. */
function replayedDocument() {
  const copy = document.documentElement.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(".ph-no-capture").forEach((element) => element.remove());
  return copy.outerHTML;
}

describe("ThemeLayer device typeface", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {}
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("applies the device font without naming it in replayed markup", async () => {
    userPreferences.setAppearance({ typeface: "Inter" });
    render(ThemeLayer);
    await waitFor(() => expect(pageFont()).toMatch(/^Inter, /));
    expect(replayedDocument()).toContain("Inter");

    userPreferences.setAppearance({ typeface: "Example Serif" });
    await waitFor(() =>
      expect(pageFont()).toContain('"Example Serif", "Twenty One Native"')
    );
    expect(replayedDocument()).not.toContain("Example Serif");

    userPreferences.setAppearance({ typeface: "Inter" });
    await waitFor(() => expect(pageFont()).toMatch(/^Inter, /));
  });
});
