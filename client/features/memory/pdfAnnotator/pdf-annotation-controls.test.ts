import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import TextInput from "@21n/ui/elements/input/TextInput.svelte";
import TracesPanel from "@nucleum/features/memory/pdfAnnotator/TracesPanel.svelte";
import CommentEditor from "@nucleum/features/memory/pdfAnnotator/comment/CommentEditor.svelte";

describe("CommentEditor", () => {
  it("updates an existing comment with the edited text", async () => {
    const onUpdate = vi.fn();
    render(CommentEditor, {
      props: { editingItemType: "COMMENT", comment: "Example", onUpdate }
    });

    const field = screen.getByPlaceholderText("Enter your comment");
    expect((field as HTMLTextAreaElement).value).toBe("Example");
    await fireEvent.input(field, { target: { value: "Example edited" } });
    await fireEvent.click(screen.getByRole("button", { name: "Update" }));

    expect(onUpdate).toHaveBeenCalledWith("Example edited");
  });

  it("reports Escape from the comment field once and leaves other keys alone", async () => {
    const onEscape = vi.fn();
    render(CommentEditor, { props: { editingItemType: "COMMENT", onEscape } });

    const field = screen.getByPlaceholderText("Enter your comment");
    await fireEvent.keyDown(field, { key: "a" });
    expect(onEscape).not.toHaveBeenCalled();
    await fireEvent.keyDown(field, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledOnce();
  });

  it("lets shell shortcuts bubble and keeps comment Escape local", async () => {
    const keydown = vi.fn();
    const onEscape = vi.fn();
    window.addEventListener("keydown", keydown);
    try {
      render(CommentEditor, { props: { editingItemType: "COMMENT", onEscape } });
      const field = screen.getByRole("textbox");
      const shortcut = new KeyboardEvent("keydown", {
        key: "k",
        metaKey: true,
        bubbles: true
      });

      await fireEvent(field, shortcut);
      expect(keydown.mock.calls[0]?.[0]).toBe(shortcut);
      const closeShortcut = new KeyboardEvent("keydown", {
        key: "Escape",
        metaKey: true,
        bubbles: true
      });
      await fireEvent(field, closeShortcut);
      expect(keydown.mock.calls[1]?.[0]).toBe(closeShortcut);
      expect(onEscape).not.toHaveBeenCalled();

      await fireEvent.keyDown(field, { key: "Escape" });
      expect(keydown).toHaveBeenCalledTimes(2);
      expect(onEscape).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("keydown", keydown);
    }
  });

  it("focuses the comment field when its padding is clicked", async () => {
    const { container } = render(CommentEditor, {
      props: { editingItemType: "COMMENT" }
    });
    const field = screen.getByRole("textbox");
    expect(field.closest("button")).toBeNull();
    expect(document.activeElement).not.toBe(field);
    const padding = container.querySelector(
      "[data-pdf-annotation-overlay] > div"
    )!;
    await fireEvent.click(padding);
    expect(document.activeElement).toBe(field);
  });
});

it("lets password field shortcuts bubble from a non-interactive container", async () => {
  const keydown = vi.fn();
  window.addEventListener("keydown", keydown);
  try {
    render(TextInput, {
      props: {
        type: "password",
        ariaLabel: "Document password",
        isPlainContainer: true,
        bubbleKeydown: true
      }
    });
    const field = screen.getByLabelText("Document password");
    expect(field.closest("button")).toBeNull();
    await fireEvent.keyDown(field, { key: "k", metaKey: true });
    expect(keydown).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("keydown", keydown);
  }
});

describe("TracesPanel", () => {
  it("opens a note from its text and deletes it without opening it", async () => {
    const onTraceClicked = vi.fn();
    const handleAnnotDelete = vi.fn();
    render(TracesPanel, {
      props: {
        annots: [{ id: "fake-trace", pageNumber: 2, comment: "Example note" }],
        handleAnnotDelete,
        onTraceClicked
      }
    });

    const note = screen.getByRole("button", { name: "Example note" });
    await fireEvent.click(note);
    expect(onTraceClicked).toHaveBeenCalledWith({ id: "fake-trace", pageNumber: 2 });

    const remove = screen.getAllByRole("button").at(-1)!;
    expect(note.contains(remove)).toBe(false);
    await fireEvent.click(remove);
    expect(handleAnnotDelete).toHaveBeenCalledWith(null, "fake-trace");
    expect(onTraceClicked).toHaveBeenCalledOnce();
  });
});
