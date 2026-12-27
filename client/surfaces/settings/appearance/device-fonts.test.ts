import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Orientation } from "@21n/ui/elements/direction.enum";
import { Theme } from "@21n/theme/appearance.type";
import { AnalyticsCardType } from "@nucleum/features/focus/analytics/analytics.types";
import AnalyticsChart from "@nucleum/features/focus/analytics/page/AnalyticsChart.svelte";
import appearance from "@nucleum/shared-state/appearance/appearance.store";
import { builtInAppearanceProfiles } from "@nucleum/shared-state/appearance/appearance-profiles";
import {
  featuredFallbackStack,
  resolveDeviceTypefaceStack
} from "@nucleum/shared-state/appearance/typeface";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import AppearanceProfileCard from "./AppearanceProfileCard.svelte";
import TypefaceSelector from "./TypefaceSelector.svelte";

const drawnChart = vi.hoisted(() => ({
  props: undefined as { options: { typeface: string } } | undefined
}));
vi.mock("@21n/ui/compositions/charts/EChart.svelte", () => ({
  default: (_anchor: unknown, props: typeof drawnChart.props) => {
    drawnChart.props = props;
  }
}));

const showFonts = "Show fonts on this device";

function renderPicker(value = "Twenty One Native") {
  const onSelect = vi.fn();
  render(TypefaceSelector, {
    value,
    label: { label: "Font", orientation: Orientation.Vertical },
    onSelect
  });
  return onSelect;
}

describe("device fonts", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="popovers"></div>';
    vi.stubGlobal("isSecureContext", true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses a featured fallback and treats the chosen name as a single CSS family", () => {
    expect(resolveDeviceTypefaceStack("Example Serif")).toBe(
      '"Example Serif", "Twenty One Native", system-ui, sans-serif'
    );
    expect(resolveDeviceTypefaceStack('Example "Serif", UI')).toBe(
      '"Example \\22 Serif\\22 , UI", "Twenty One Native", system-ui, sans-serif'
    );
  });

  it("keeps only the Featured group if the browser cannot enumerate fonts", async () => {
    vi.stubGlobal("queryLocalFonts", undefined);
    renderPicker();

    await fireEvent.click(screen.getByRole("button", { name: /Twenty One Native/ }));

    expect(await screen.findByText("Featured", { exact: true })).toBeTruthy();
    expect(screen.queryByText("On this device", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: showFonts })).toBeNull();
  });

  it.each([true, false])(
    "keeps the synced name and shows unknown availability before enumeration (API supported: %s)",
    async (isSupported) => {
      const query = vi.fn();
      vi.stubGlobal("queryLocalFonts", isSupported ? query : undefined);
      const onSelect = renderPicker("Example Serif");

      const trigger = await screen.findByRole("button", {
        name: "Font: Example Serif (availability unknown)"
      });
      const status = screen.getByText("(availability unknown)", { exact: true });
      expect(trigger.contains(status)).toBe(true);
      const preview = status.closest<HTMLElement>("[data-device-typeface-preview]");
      expect(preview?.style.fontFamily).toContain('"Twenty One Native", system-ui, sans-serif');
      expect(preview?.closest(".ph-no-capture.ph-mask")).not.toBeNull();
      expect(query).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
    }
  );

  it("leaves Featured usable and offers a retry if font access is denied", async () => {
    vi.stubGlobal("queryLocalFonts", vi.fn().mockRejectedValue(new Error("Denied")));
    const onSelect = renderPicker();

    await fireEvent.click(screen.getByRole("button", { name: /Twenty One Native/ }));
    await fireEvent.click(await screen.findByRole("button", { name: showFonts }));

    expect((await screen.findByRole("status")).textContent).toContain("Could not access device fonts");
    expect(screen.getByRole("button", { name: showFonts })).toHaveProperty("disabled", false);
    await fireEvent.click(screen.getByRole("button", { name: "Inter" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ detail: "Inter" })
    );
  });

  it("queries only after opt-in and passes only the chosen family to preferences", async () => {
    const readBytes = vi.fn();
    const query = vi.fn().mockResolvedValue([
      { family: "Example Mono", fullName: "Example Mono Bold", blob: readBytes },
      { family: "Example Mono", fullName: "Example Mono Regular", blob: readBytes },
      { family: "Inter", blob: readBytes }
    ]);
    vi.stubGlobal("queryLocalFonts", query);
    const onSelect = renderPicker("Missing Example Serif");

    expect(query).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole("button", { name: /Missing Example Serif/ }));
    expect(query).not.toHaveBeenCalled();
    await fireEvent.click(await screen.findByRole("button", { name: showFonts }));

    expect(query).toHaveBeenCalledTimes(1);
    const deviceFont = await screen.findByRole("button", { name: "Example Mono" });
    expect(deviceFont.closest(".ph-no-capture.ph-mask")).not.toBeNull();
    const label = await screen.findByText("Missing Example Serif (not on this device)");
    expect(label.style.fontFamily).toContain('"Twenty One Native", system-ui, sans-serif');
    expect(screen.queryByText("(availability unknown)", { exact: true })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Inter" })).toHaveLength(1);
    expect(onSelect).not.toHaveBeenCalled();
    await fireEvent.click(deviceFont);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ detail: "Example Mono" })
    );
    expect(readBytes).not.toHaveBeenCalled();
  });

  it("masks a saved profile's summary only when it names a device font", () => {
    const [profile] = builtInAppearanceProfiles;
    const summary = (darkTypeface: string) => {
      const { container, unmount } = render(AppearanceProfileCard, {
        profile: { ...profile, settings: { ...profile.settings, darkTypeface } },
        isApplied: false,
        onApply: vi.fn()
      });
      const text = container.querySelector(
        '[data-testid="appearance-profile-summary"]'
      );
      expect(text?.textContent).toContain(darkTypeface);
      const isMasked = text?.matches(".ph-no-capture.ph-mask");
      unmount();
      return isMasked;
    };

    expect(summary("Example Mono")).toBe(true);
    expect(summary("Inter")).toBe(false);
  });

  it("draws charts in the shown mode's font and in a featured font on print", async () => {
    userPreferences.setAppearance({
      typeface: "Inter",
      darkTypeface: "Example Serif"
    });
    const theme = vi.spyOn(appearance, "subscribe");
    const shown = { theme: Theme.DARK, colorScheme: { isDark: true, colors: {} } };
    theme.mockImplementation((run: any) => {
      run(shown);
      return () => {};
    });
    render(AnalyticsChart, {
      chart: {
        id: "example-chart",
        type: AnalyticsCardType.DONUT,
        period: { scale: "DAYS", value: { type: "RELATIVE", param: -7 } }
      } as any,
      rawData: [
        { focus: 60, brek: 0, objectiveLabel: "Example", start: "2026-01-01T10:00:00Z" }
      ] as any,
      objectiveColors: []
    });
    const font = () => drawnChart.props?.options.typeface;

    expect(font()).toBe(resolveDeviceTypefaceStack("Example Serif"));
    window.dispatchEvent(new Event("beforeprint"));
    expect(font()).toBe(featuredFallbackStack);
    window.dispatchEvent(new Event("afterprint"));
    expect(font()).toBe(resolveDeviceTypefaceStack("Example Serif"));
  });
});
