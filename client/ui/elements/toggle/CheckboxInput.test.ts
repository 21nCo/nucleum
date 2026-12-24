import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createRawSnippet } from "svelte";
import { describe, expect, it, vi } from "vitest";
import CheckboxInput from "./CheckboxInput.svelte";

const children = createRawSnippet(() => ({
  render: () => "<span>drawn box</span>"
}));

describe("CheckboxInput", () => {
  it("toggles a drawn checkbox by click, Space and Enter, then notifies", async () => {
    const user = userEvent.setup();
    const seen: Array<string | null> = [];
    const onclick = vi.fn();
    render(CheckboxInput, {
      props: { label: "Fake task", testId: "fake-box", onclick, children }
    });
    const checkbox = screen.getByRole("checkbox", { name: "Fake task" });
    expect(checkbox.getAttribute("data-testid")).toBe("fake-box");
    seen.push(checkbox.getAttribute("aria-checked"));
    await user.click(checkbox);
    seen.push(checkbox.getAttribute("aria-checked"));
    await user.keyboard(" ");
    seen.push(checkbox.getAttribute("aria-checked"));
    await user.keyboard("{Enter}");
    seen.push(checkbox.getAttribute("aria-checked"));
    expect(seen).toEqual(["false", "true", "false", "true"]);
    expect(onclick).toHaveBeenCalledTimes(3);
  });

  it("keeps the native box and visible label without a drawn box", async () => {
    render(CheckboxInput, { props: { label: "Fake option", checked: true } });
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox");
    expect(checkbox.type).toBe("checkbox");
    expect(checkbox.checked).toBe(true);
    expect(screen.getByText("Fake option")).toBeTruthy();
    await userEvent.setup().click(checkbox);
    expect(checkbox.checked).toBe(false);
  });
});
