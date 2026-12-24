import { fireEvent, render, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import { describe, expect, it, vi } from "vitest";
import CheckboxInput from "./CheckboxInput.svelte";

const children = createRawSnippet(() => ({
  render: () => "<span>drawn box</span>"
}));

describe("CheckboxInput", () => {
  it("announces a drawn checkbox and reports each toggle", async () => {
    const onclick = vi.fn();
    render(CheckboxInput, {
      props: {
        label: "Fake task",
        testId: "fake-box",
        onclick,
        children
      }
    });
    const checkbox = screen.getByRole("checkbox", { name: "Fake task" });
    expect(checkbox).toBeInstanceOf(HTMLButtonElement);
    expect(checkbox.getAttribute("data-testid")).toBe("fake-box");
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    await fireEvent.click(checkbox);
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    await fireEvent.click(checkbox);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    expect(onclick).toHaveBeenCalledTimes(2);
  });

  it("keeps the native box and visible label without a drawn box", async () => {
    render(CheckboxInput, { props: { label: "Fake option", checked: true } });
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox");
    expect(checkbox.type).toBe("checkbox");
    expect(checkbox.checked).toBe(true);
    expect(screen.getByText("Fake option")).toBeTruthy();
    await fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
  });
});
