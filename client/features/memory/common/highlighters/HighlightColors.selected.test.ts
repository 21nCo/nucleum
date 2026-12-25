import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import HighlightColors from "@nucleum/features/memory/common/highlighters/HighlightColors.svelte";

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    kv: {
      signal: (_key: string, options: { defaultValue: unknown }) => ({
        subscribe: (run: (value: unknown) => void) => run(options.defaultValue)
      })
    }
  }
}));

function pressedColours() {
  return screen
    .getAllByRole("button", { pressed: true })
    .map((swatch) => swatch.getAttribute("aria-label"));
}

describe("Highlight colour swatches", () => {
  it("tell assistive technology which colour is selected", async () => {
    render(HighlightColors, { props: { selected: "2" } });
    expect(screen.getAllByRole("button", { pressed: false })).toHaveLength(4);
    expect(pressedColours()).toEqual(["Yellow"]);

    await fireEvent.click(screen.getByRole("button", { name: "Blue" }));
    expect(pressedColours()).toEqual(["Blue"]);
  });
});
