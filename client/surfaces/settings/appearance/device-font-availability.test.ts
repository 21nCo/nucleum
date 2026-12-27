import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Orientation } from "@21n/ui/elements/direction.enum";
import TypefaceSelector from "./TypefaceSelector.svelte";

const showFonts = "Show fonts on this device";

describe("device font availability without enumeration", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="popovers"></div>';
    vi.stubGlobal("isSecureContext", true);
  });

  afterEach(() => vi.unstubAllGlobals());

  const renderPicker = (value = "Twenty One Native") => {
    const onSelect = vi.fn();
    render(TypefaceSelector, {
      value,
      label: { label: "Font", orientation: Orientation.Vertical },
      onSelect
    });
    return onSelect;
  };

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
});
