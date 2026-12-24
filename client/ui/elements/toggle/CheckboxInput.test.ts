import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import CheckboxInput from "./CheckboxInput.svelte";

describe("CheckboxInput", () => {
  it("is named by its label and toggles once from the label or the box", async () => {
    render(CheckboxInput, { label: "Fake option", checked: true });
    const checkbox = screen.getByRole("checkbox", {
      name: "Fake option"
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);

    await fireEvent.click(screen.getByText("Fake option"));
    expect(checkbox.checked).toBe(false);

    await fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
  });

  it("keeps each label with its own box", async () => {
    render(CheckboxInput, { label: "Fake first" });
    render(CheckboxInput, { label: "Fake second" });

    await fireEvent.click(screen.getByText("Fake second"));

    const box = (name: string) =>
      screen.getByRole("checkbox", { name }) as HTMLInputElement;
    expect(box("Fake first").checked).toBe(false);
    expect(box("Fake second").checked).toBe(true);
  });
});
