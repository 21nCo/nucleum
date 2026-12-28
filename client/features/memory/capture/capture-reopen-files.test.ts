import { MemoryStorageAdapter } from "@datafn/client";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { datafn } from "@nucleum/datafn/datafn.store";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import { LinkType } from "@nucleum/datafn/link.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { NoteNotStoredError } from "./capture-persistence";
import { insertNodes, shownErrors, upload } from "./capture-refusal.test.setup";
import { ActiveCaptureStore, clipboard } from "./capture.store";
import { CaptureMethod, type ICapture, type ICaptureLink } from "./capture.type";
import FileUploader from "./FileUploader.svelte";

vi.hoisted(() => {
  Element.prototype.animate = (() => ({
    cancel: () => undefined,
    finished: Promise.resolve()
  })) as never;
});

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), openResource: vi.fn() }
}));

const refusal = new NoteNotStoredError({ ok: false });
const draftTitle = "Files to save";
const draftFields = { label: draftTitle, method: CaptureMethod.MARKDOWN };
const acceptNodes = async (nodes: unknown) => [nodes].flat();

function pickPdfs(container: HTMLElement, names: string[]) {
  const files = names.map(
    (name) => new File(["fake"], name, { type: "application/pdf" })
  );
  return fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files }
  });
}

describe("Reopening a Capture draft with files", () => {
  let captureStore: ActiveCaptureStore;

  beforeEach(async () => {
    toasts.reset();
    upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
    insertNodes.mockReset().mockRejectedValue(refusal);
    await datafn.switchContext({ storage: new MemoryStorageAdapter() });
    captureStore = new ActiveCaptureStore(generateResourceId(Resource.capture));
    await captureStore.modify(draftFields);
  });

  afterEach(() => {
    cleanup();
    clipboard.set(null);
    toasts.reset();
  });

  it.each([
    {
      scenario: "a single refused file",
      names: ["one.pdf"],
      summary: "1 file selected",
      save: "Save"
    },
    {
      scenario: "a batch with one refused note",
      names: ["one.pdf", "two.pdf"],
      summary: "2 files selected",
      save: "Save all"
    }
  ])("offers $scenario again and saves only its missing note", async ({
    names,
    summary,
    save
  }) => {
    const first = render(FileUploader, { captureStore });
    if (names.length > 1) insertNodes.mockImplementationOnce(acceptNodes);
    await pickPdfs(first.container, names);
    await first.findByText(summary);
    if (names.length > 1) {
      await fireEvent.click(first.getByRole("button", { name: save }));
    }
    await waitFor(() => expect(shownErrors()).toHaveLength(1));
    first.unmount();

    const selection = captureStore.get().selectedFiles;
    const draft = (await datafn.capture.select(captureStore.id)) as ICapture;
    captureStore.load(draft);

    expect(captureStore.get()).toMatchObject({
      label: draftTitle,
      method: CaptureMethod.UPLOAD
    });
    expect(captureStore.get().selectedFiles).toBe(selection);
    const reopened = render(FileUploader, { captureStore });
    expect(reopened.queryByText(summary)).not.toBeNull();
    insertNodes.mockImplementation(acceptNodes);
    await fireEvent.click(reopened.getByRole("button", { name: save }));
    await waitFor(() => {
      expect(captureStore.get().selectedFiles).toBeUndefined();
      expect(reopened.queryByText(summary)).toBeNull();
    });
    expect(insertNodes).toHaveBeenCalledTimes(names.length + 1);
    expect(insertNodes.mock.lastCall?.[0]).toMatchObject(
      names.length === 1
        ? [expect.objectContaining({ label: draftTitle })]
        : { label: "two.pdf" }
    );
  });

  it("opens a draft without files in Markdown", async () => {
    captureStore.load((await datafn.capture.select(captureStore.id)) as ICapture);

    expect(captureStore.get().method).toBe(CaptureMethod.MARKDOWN);
  });

  it("opens Audio first when the draft also has an unsaved recording", async () => {
    const { container, findByText } = render(FileUploader, { captureStore });
    await pickPdfs(container, ["one.pdf", "two.pdf"]);
    await findByText("2 files selected");
    await expect(
      captureStore.saveAudioRecording(new Blob(["fake"]), 1)
    ).rejects.toBeInstanceOf(NoteNotStoredError);

    captureStore.load((await datafn.capture.select(captureStore.id)) as ICapture);

    expect(captureStore.get().method).toBe(CaptureMethod.AUDIO);
    expect(captureStore.get().selectedFiles?.totalCount).toBe(2);
  });

  it.each([
    { content: "written text", recording: false },
    {
      content: "a recording block that exists only in the stored body",
      recording: true
    }
  ])("keeps $content in Markdown while file notes are pending", async ({
    recording
  }) => {
    const { container, findByText } = render(FileUploader, { captureStore });
    await pickPdfs(container, ["one.pdf", "two.pdf"]);
    await findByText("2 files selected");
    const selection = captureStore.get().selectedFiles;
    const id = generateResourceId(Resource.node);
    const body: NonNullable<ICapture["body"]> = {
      blocks: [
        recording
          ? { id, contentType: NodeType.EMBED, body: { subType: NodeType.AUDIO } }
          : { id, contentType: NodeType.SIMPLE_TEXT, body: "Keep this draft text" }
      ]
    };
    captureStore.update((state) => ({ ...state, body }));
    await captureStore.modify({ body });
    if (recording) {
      await expect(
        captureStore.saveAudioRecording(new Blob(["fake"]), 1, {
          isEmbedContext: true,
          embedBlockId: id
        })
      ).rejects.toBeInstanceOf(NoteNotStoredError);
      captureStore.update((state) => ({ ...state, body: { blocks: [] } }));
    }

    captureStore.load((await datafn.capture.select(captureStore.id)) as ICapture);

    expect(captureStore.get().body).toEqual(body);
    expect(captureStore.get().method).toBe(CaptureMethod.MARKDOWN);
    expect(captureStore.get().selectedFiles).toBe(selection);
    if (recording) {
      expect(captureStore.holdForUnsavedEmbedRecording()).toBe(true);
    }
  });

  it.each([
    {
      label: "Keep this heading",
      headingBody: "",
      method: CaptureMethod.MARKDOWN
    },
    { label: "", headingBody: "", method: CaptureMethod.UPLOAD },
    { label: "", headingBody: "Old pasted heading", method: CaptureMethod.UPLOAD },
    { label: "", headingBody: undefined, method: CaptureMethod.UPLOAD },
    { label: "&nbsp;", headingBody: "", method: CaptureMethod.UPLOAD }
  ])("reopens a heading-only draft in $method for label $label and body $headingBody", async ({
    label,
    headingBody,
    method
  }) => {
    const { container } = render(FileUploader, { captureStore });
    await pickPdfs(container, ["one.pdf"]);
    await waitFor(() => expect(shownErrors()).toHaveLength(1));

    const body = {
      blocks: [
        {
          id: generateResourceId(Resource.node),
          contentType: NodeType.HEADING1,
          ...(headingBody !== undefined && { body: headingBody }),
          label
        }
      ]
    } as NonNullable<ICapture["body"]>;
    await captureStore.modify({ body, label: null });
    const draft = (await datafn.capture.select(captureStore.id)) as ICapture;
    captureStore.load(draft);

    expect(captureStore.get().body).toEqual(body);
    expect(captureStore.get().method).toBe(method);
    expect(captureStore.get().selectedFiles?.files).toMatchObject([
      { file: { name: "one.pdf" } }
    ]);
    expect(captureStore.get().selectedFiles?.files[0]?.savedNode).toBeUndefined();
  });

  it.each([
    { blockType: NodeType.DIVIDER, method: CaptureMethod.MARKDOWN },
    { blockType: NodeType.DOUBLE_DIVIDER, method: CaptureMethod.MARKDOWN },
    { blockType: NodeType.SIMPLE_TEXT, method: CaptureMethod.UPLOAD }
  ] as const)("reopens a draft with a refused file and a blank $blockType block in $method", async ({
    blockType,
    method
  }) => {
    const { container } = render(FileUploader, { captureStore });
    await pickPdfs(container, ["one.pdf"]);
    await waitFor(() => expect(shownErrors()).toHaveLength(1));

    const body: NonNullable<ICapture["body"]> = {
      blocks: [{ id: generateResourceId(Resource.node), contentType: blockType, body: "" }]
    };
    await captureStore.modify({ body, label: null });
    captureStore.load((await datafn.capture.select(captureStore.id)) as ICapture);

    expect(captureStore.get().method).toBe(method);
    expect(captureStore.get().body).toEqual(body);
  });

  it("reopens in Markdown after the selected files have become embeds", async () => {
    insertNodes.mockImplementation(acceptNodes);
    const { container, findByText } = render(FileUploader, { captureStore });
    await pickPdfs(container, ["one.pdf", "two.pdf"]);
    await findByText("2 files selected");
    const selection = captureStore.get().selectedFiles!;
    clipboard.set({ multipleFiles: selection });
    await captureStore.onClipboard();

    const embeds = () =>
      captureStore.get().body?.blocks.filter(
        (block) => block.contentType === NodeType.EMBED
      );
    expect(embeds()).toHaveLength(2);
    await captureStore.persistContent();
    expect(selection.files.every((file) => file.savedNode)).toBe(true);
    captureStore.load((await datafn.capture.select(captureStore.id)) as ICapture);

    expect(captureStore.get().method).toBe(CaptureMethod.MARKDOWN);
    expect(embeds()).toHaveLength(2);
  });

  it("keeps a late file-save refusal out of the text note started after Go back", async () => {
    const oldLink: ICaptureLink = {
      from: "root",
      to: "node:old-link" as IRecordId,
      toType: Resource.node,
      linkType: LinkType.DIRECT
    };
    const oldProperty = { id: "property:old", value: "Old upload value" };
    captureStore.update((state) => ({
      ...state,
      links: [oldLink],
      propertyValues: [oldProperty]
    }));
    let finishUpload!: (files: { id: string }[]) => void;
    upload.mockReturnValueOnce(
      new Promise((resolve) => {
        finishUpload = resolve;
      })
    );
    const view = render(FileUploader, {
      captureStore,
      onClear: () => captureStore.reset()
    });
    await pickPdfs(view.container, ["one.pdf", "two.pdf"]);
    await fireEvent.click(await view.findByRole("button", { name: "Save all" }));
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    try {
      await fireEvent.click(view.container.querySelector(".justify-end button")!);
      view.unmount();
      await captureStore.init({ method: CaptureMethod.MARKDOWN });
      const body = captureStore.get().body!;
      body.blocks[0].body = "New note text";
      await captureStore.modify({ label: "New note", body });
    } finally {
      finishUpload([{ id: "file:first" }]);
    }
    await waitFor(() =>
      expect(shownErrors()).toContain("Note not saved. Keep this open and try again.")
    );
    expect(insertNodes).toHaveBeenCalledOnce();

    expect(captureStore.get()).toMatchObject({
      label: "New note",
      method: CaptureMethod.MARKDOWN
    });
    expect(captureStore.get().selectedFiles).toBeUndefined();
    expect(captureStore.get().links ?? []).toEqual([]);
    expect(captureStore.get().propertyValues ?? []).toEqual([]);
    insertNodes.mockImplementation(acceptNodes);
    expect(await captureStore.save()).toBe(true);
    expect(insertNodes.mock.lastCall?.[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "New note", text: "New note text" })
      ])
    );
  });
});
