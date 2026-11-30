import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
import InterfaceSizeSetting from "@nucleum/surfaces/settings/appearance/InterfaceSizeSetting.svelte";

afterEach(() => {
  cleanup();
  userPreferences.setAccessibilitySizingFactor(1);
});

describe("InterfaceSizeSetting", () => {
  it("names its slider and speaks the size it sets", async () => {
    userPreferences.setAccessibilitySizingFactor(1);
    const view = render(InterfaceSizeSetting);
    await tick();
    const slider = view.getByRole("slider", { name: "Interface size" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Default");

    await fireEvent.input(slider, { target: { value: "2" } });
    await tick();
    expect(get(userPreferences).accessibilitySizingFactor).toBe(2);
    expect(slider.getAttribute("aria-valuetext")).toBe("Larger +2");
  });
});
