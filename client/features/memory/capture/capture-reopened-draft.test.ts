import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captureMutate: vi.fn(),
  upload: vi.fn()
}));

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), openResource: vi.fn() }
}));
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: vi.fn(() => true) }
}));
vi.mock("@nucleum/features/memory/capture/capture-location", () => ({
  resolveLocation: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/features/memory/capture/capture-metadata", () => ({
  parseMetadata: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/shared-state/files/file-upload", () => ({
  fileUpload: { uploadFileV2: mocks.upload },
  isUploadFailureShown: () => false
}));
vi.mock("@nucleum/datafn/datafn.store", () => {
  const mutate = vi.fn(async () => ({ ok: true }));
  return {
    datafn: {
      capture: { mutate: mocks.captureMutate },
      node: { mutate },
      table: () => ({ mutate })
    }
  };
});

import { generateResourceId } from "@nucleum/datafn/id.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { ActiveCaptureStore, clipboard } from "./capture.store";
import type { ICapture, IPasteCaptureData } from "./capture.type";
import CaptureTitle from "./CaptureTitle.svelte";

let draftId: IRecordId;

const bodyOf = (text: string) => ({
  blocks: [
    {
      id: "node:fake-block" as IRecordId,
      contentType: NodeType.SIMPLE_TEXT as const,
      body: text
    }
  ]
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

const calls = (operation: string) =>
  mocks.captureMutate.mock.calls
    .map(([mutation]) => mutation)
    .filter((mutation) => mutation.operation === operation);

function failOn(operation: "merge" | "delete") {
  mocks.captureMutate.mockImplementation(
    async (mutation: { operation: string }) => {
      if (mutation.operation === operation) throw new Error("fake failure");
      return { ok: true };
    }
  );
}

/** Types `text` into the draft and saves it as a note. */
async function saveNote(text: string) {
  const capture = ActiveCaptureStore.resolve(draftId);
  capture.update((store) => ({ ...store, body: bodyOf(text) }));
  await capture.save();
  await settle();
  expect(calls("delete")).toHaveLength(1);
  mocks.captureMutate.mockClear();
  return capture;
}

/** Opens the draft again with `text` as its stored body. */
function reopen(text: string) {
  const reopened = ActiveCaptureStore.resolve(draftId);
  reopened.load({ id: draftId, body: bodyOf(text) } as ICapture);
  return reopened;
}

/** Keeps the next upload waiting until the returned function is called. */
function holdUpload() {
  let finish: (files: { id: string }[]) => void = () => undefined;
  mocks.upload.mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve))
  );
  return () => finish([{ id: "file:fake" }]);
}

describe("a draft after its note was saved", () => {
  beforeEach(() => {
    mocks.upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
    draftId = generateResourceId(Resource.capture);
    mocks.captureMutate.mockReset().mockResolvedValue({ ok: true });
  });

  it("saves new text once it is opened again after its removal failed", async () => {
    failOn("delete");
    await saveNote("Saved text");

    const reopened = ActiveCaptureStore.resolve(draftId);
    reopened.load({ id: draftId, body: bodyOf("Saved text") } as ICapture);
    reopened.update((store) => ({ ...store, body: bodyOf("New text") }));
    await reopened.persistContent();

    expect(mocks.captureMutate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        operation: "merge",
        id: draftId,
        record: expect.objectContaining({ body: bodyOf("New text") })
      })
    );
  });

  describe("with a content save scheduled before it is opened again", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const schedule = (capture: ActiveCaptureStore) =>
      capture.onMdContentChanges(new CustomEvent("change"));

    it.each([
      ["before the note was saved", true],
      ["after the note was saved", false]
    ])(
      "writes nothing without a new edit when it was scheduled %s",
      async (_name, isBeforeSave) => {
        failOn("delete");
        if (isBeforeSave) schedule(ActiveCaptureStore.resolve(draftId));
        const capture = await saveNote("Saved text");
        if (!isBeforeSave) schedule(capture);

        reopen("Saved text");
        await vi.advanceTimersByTimeAsync(1000);

        expect(mocks.captureMutate).not.toHaveBeenCalled();
      }
    );

    it("writes nothing when Capture was also cleared after the save", async () => {
      failOn("delete");
      schedule(ActiveCaptureStore.resolve(draftId));
      (await saveNote("Saved text")).reset();

      reopen("Saved text");
      await vi.advanceTimersByTimeAsync(1000);

      expect(mocks.captureMutate).not.toHaveBeenCalled();
    });

    it("writes a new edit once", async () => {
      failOn("delete");
      schedule(await saveNote("Saved text"));

      const reopened = reopen("Saved text");
      reopened.update((store) => ({ ...store, body: bodyOf("New text") }));
      schedule(reopened);
      await vi.advanceTimersByTimeAsync(1000);

      expect(mocks.captureMutate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          operation: "merge",
          record: expect.objectContaining({ body: bodyOf("New text") })
        })
      );
    });

    it("still writes when its note was never saved", async () => {
      schedule(ActiveCaptureStore.resolve(draftId));

      reopen("Draft text");
      await vi.advanceTimersByTimeAsync(1000);

      expect(calls("merge")).toHaveLength(1);
    });
  });

  describe("with a paste that finishes after it is opened again", () => {
    const file = new File(["fake image"], "fake.png", { type: "image/png" });
    const contentType = NodeType.IMAGE;

    const paste = (capture: ActiveCaptureStore, data: unknown) => {
      clipboard.set(data as IPasteCaptureData);
      return capture.onClipboard();
    };

    it.each([
      ["one file", { file, contentType }],
      ["several files", { multipleFiles: { files: [{ file, contentType }] } }]
    ])(
      "keeps the new text when the paste before the save had %s",
      async (_name, data) => {
        failOn("delete");
        const finishPaste = holdUpload();
        const pasted = paste(ActiveCaptureStore.resolve(draftId), data);
        await saveNote("Saved text");

        const reopened = reopen("Saved text");
        reopened.update((store) => ({ ...store, body: bodyOf("New text") }));
        await reopened.persistContent();
        finishPaste();
        await pasted;
        await settle();

        expect(mocks.captureMutate).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            record: expect.objectContaining({ body: bodyOf("New text") })
          })
        );
        expect(reopened.get().body).toEqual(bodyOf("New text"));
        expect(reopened.get().links ?? []).toEqual([]);
        expect(reopened.get().isProcessingClipboard).toBe(false);
      }
    );

    it("leaves a Capture that was cleared after the save empty", async () => {
      failOn("delete");
      const finishPaste = holdUpload();
      const capture = ActiveCaptureStore.resolve(draftId);
      const pasted = paste(capture, { file, contentType });
      await saveNote("Saved text");

      capture.reset();
      const { body } = capture.get();
      finishPaste();
      await pasted;
      await settle();

      expect(mocks.captureMutate).not.toHaveBeenCalled();
      expect(capture.get()).toMatchObject({ body, isEmpty: true });
    });

    it("saves a file pasted into the reopened draft", async () => {
      failOn("delete");
      await saveNote("Saved text");

      const reopened = reopen("Saved text");
      await paste(reopened, { file, contentType });
      await settle();

      const [saved, pasted] = (reopened.get().body as ReturnType<typeof bodyOf>)
        .blocks;
      expect(saved.body).toBe("Saved text");
      expect(pasted.contentType).toBe(NodeType.EMBED);
      expect(calls("merge").at(-1).record.body.blocks).toHaveLength(2);
    });
  });

  describe("with a title edit", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    const typeTitle = async (
      captureStore: ActiveCaptureStore,
      text: string
    ) => {
      const { container, unmount } = render(CaptureTitle, { captureStore });
      await vi.advanceTimersByTimeAsync(20);
      const editor = container.querySelector("[contenteditable]")!;
      editor.textContent = text;
      await fireEvent.input(editor);
      expect(captureStore.get().label).toBe(text);
      return unmount;
    };

    it.each([
      ["opened again", () => undefined],
      ["cleared and opened again", (c: ActiveCaptureStore) => c.reset()]
    ])(
      "writes nothing for a title typed before the save once it is %s",
      async (_name, leave) => {
        failOn("delete");
        const capture = ActiveCaptureStore.resolve(draftId);
        const close = await typeTitle(capture, "Saved title");
        await saveNote("Saved text");
        close();
        leave(capture);

        reopen("Saved text");
        await vi.advanceTimersByTimeAsync(1000);

        expect(mocks.captureMutate).not.toHaveBeenCalled();
      }
    );

    it("writes a title typed into the reopened draft", async () => {
      failOn("delete");
      await saveNote("Saved text");

      await typeTitle(reopen("Saved text"), "New title");
      await vi.advanceTimersByTimeAsync(1000);

      expect(mocks.captureMutate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          operation: "merge",
          record: { id: draftId, label: "New title" }
        })
      );
    });
  });

  it.each([
    ["succeeded", () => undefined],
    ["failed", () => failOn("delete")]
  ])(
    "is not written by a late key press when its removal %s",
    async (_name, prepare) => {
      prepare();
      const capture = await saveNote("Saved text");

      capture.update((store) => ({ ...store, body: bodyOf("Late text") }));
      await capture.persistContent();

      expect(mocks.captureMutate).not.toHaveBeenCalled();
    }
  );
});
