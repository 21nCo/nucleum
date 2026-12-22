import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import TextButton from "@21n/ui/elements/button/TextButton.svelte";

describe("TextButton", () => {
  it("renders a named native button that does not submit its form", async () => {
    const onclick = vi.fn();
    render(TextButton, { label: "Sign in", class: "sign-in", onclick });
    const button = screen.getByRole("button", { name: "Sign in" });

    expect(button).toHaveClass("sign-in");
    expect(button).toHaveAttribute("type", "button");
    await fireEvent.click(button);
    expect(onclick).toHaveBeenCalledOnce();
  });

  it("follows label and disabled changes", async () => {
    const onclick = vi.fn();
    const { rerender } = render(TextButton, { label: "Sign in", onclick });
    await rerender({ label: "Signing in", disabled: true });
    const button = screen.getByRole("button", { name: "Signing in" });

    expect(button).toBeDisabled();
    await fireEvent.click(button);
    expect(onclick).not.toHaveBeenCalled();
  });
});
