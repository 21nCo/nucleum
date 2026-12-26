import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Orientation } from "@21n/ui/elements/direction.enum";
import { resolveDeviceTypefaceStack } from "@nucleum/shared-state/appearance/typeface";
import TypefaceSelector from "./TypefaceSelector.svelte";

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

  it("keeps the synced name and fallback when the font's presence is unknown", async () => {
    const query = vi.fn();
    vi.stubGlobal("queryLocalFonts", query);
    const onSelect = renderPicker("Example Serif");

    const label = await screen.findByText("Example Serif", { exact: true });
    expect(label.style.fontFamily).toContain('"Twenty One Native", system-ui, sans-serif');
    expect(label.closest(".ph-no-capture.ph-mask")).not.toBeNull();
    expect(query).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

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
    expect(screen.getAllByRole("button", { name: "Inter" })).toHaveLength(1);
    expect(onSelect).not.toHaveBeenCalled();
    await fireEvent.click(deviceFont);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ detail: "Example Mono" })
    );
    expect(readBytes).not.toHaveBeenCalled();
  });
});
