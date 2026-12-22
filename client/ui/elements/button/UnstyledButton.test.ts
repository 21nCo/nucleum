import { fireEvent, render, screen } from "@testing-library/svelte";
import { createAttachmentKey } from "svelte/attachments";
import { describe, expect, it, vi } from "vitest";
import UnstyledButton from "./UnstyledButton.svelte";

describe("UnstyledButton", () => {
  it("forwards native attributes, events, and attachments to the button", async () => {
    const attached = vi.fn();
    const onclick = vi.fn();
    const onkeydown = vi.fn();
    render(UnstyledButton, {
      props: {
        "aria-label": "Select date",
        "data-date-key": "2026-12-20",
        type: "button",
        class: "calendar-tile",
        onclick,
        onkeydown,
        [createAttachmentKey()]: attached
      }
    });

    const button = screen.getByRole("button", { name: "Select date" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("data-date-key")).toBe("2026-12-20");
    expect(button.className).toBe("calendar-tile");
    expect(attached).toHaveBeenCalledWith(button);

    button.focus();
    expect(document.activeElement).toBe(button);
    await fireEvent.keyDown(button, { key: "Enter" });
    await fireEvent.click(button);
    expect(onkeydown).toHaveBeenCalledOnce();
    expect(onclick).toHaveBeenCalledOnce();
  });
});
