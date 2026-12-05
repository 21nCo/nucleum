import { fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";

const options = [
  { label: "Light", value: "light", icon: "sun" },
  { label: "Dark", value: "dark", icon: "moon" }
];

describe("BoxSwitcher segmented options", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    );
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("names the group and marks the selected option pressed", async () => {
    const view = render(BoxSwitcher, {
      props: {
        options,
        selected: "light",
        isSegmented: true,
        ariaLabel: "Theme"
      }
    });
    await tick();
    const group = view.getByRole("group", { name: "Theme" });
    const light = group.querySelector('[aria-label="Light"]')!;
    const dark = group.querySelector('[aria-label="Dark"]')!;
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(dark.getAttribute("aria-pressed")).toBe("false");

    await fireEvent.click(dark);
    await tick();
    expect(light.getAttribute("aria-pressed")).toBe("false");
    expect(dark.getAttribute("aria-pressed")).toBe("true");
  });
});
