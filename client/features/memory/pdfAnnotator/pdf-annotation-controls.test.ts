import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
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
