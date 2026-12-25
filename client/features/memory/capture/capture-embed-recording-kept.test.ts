import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance
} from "vitest";

const mocks = vi.hoisted(() => ({
  finishedRecordings: [] as Blob[],
  editorCaptureIds: [] as string[],
  openDraft: undefined as undefined | ((draft: unknown) => void)
}));

vi.mock("$app/stores", async () => {
  const { readable } = await import("svelte/store");
  return { page: readable({ url: new URL("https://example.com/") }) };
});
vi.mock("./web/WebCaptureModal.svelte", () => ({ default: () => ({}) }));
vi.mock("./Writer.svelte", async () => {
  const { getContext } = await import("svelte");
  return {
    default: () => {
      mocks.editorCaptureIds.push(
        getContext<{ id: string }>(Context.CAPTURE).id
      );
      return {};
    }
  };
});
vi.mock("./draftSelector/CaptureDraftsAction.svelte", () => ({
  default: (
    _anchor: unknown,
    props: { onSelect: (draft: unknown) => void }
  ) => {
    mocks.openDraft = props.onSelect;
    return {};
  }
}));

vi.mock("wavesurfer.js", () => ({
  default: {
    create: () => ({
      registerPlugin: (plugin: unknown) => plugin,
      exportImage: async () => [new Blob(["fake waveform"])],
      destroy: () => undefined
    })
  }
}));
vi.mock("wavesurfer.js/dist/plugins/record", () => ({
  default: {
    create: () => {
      const handlers: Record<string, (value: unknown) => void> = {};
      let isRecording = false;
      let isPaused = false;
      return {
        on: (name: string, handler: (value: unknown) => void) => {
          handlers[name] = handler;
        },
        startRecording: async () => {
          isRecording = true;
          handlers["record-progress"](3000);
        },
        pauseRecording: () => {
          isPaused = true;
        },
        stopRecording: () => {
          isRecording = false;
          isPaused = false;
          handlers["record-end"](mocks.finishedRecordings.shift());
        },
        isRecording: () => isRecording,
        isPaused: () => isPaused,
        unAll: () => undefined,
        destroy: () => undefined
      };
    }
  }
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: {
    closeResource: vi.fn(),
    openResource: vi.fn(),
    toggleSearchParam: vi.fn()
  }
}));

import { insertNodes, shownErrors, upload } from "./capture-refusal.test.setup";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { Context } from "@nucleum/shared-state/app-context/app-store.type";
import {
  confirmationNotification,
  toasts
} from "@nucleum/shared-state/notifications/notification.store";
import { NoteNotStoredError } from "./capture-persistence";
import { ActiveCaptureStore } from "./capture.store";
import type { ICapture } from "./capture.type";

const { default: EmbedContent } =
  await import("@nucleum/features/memory/markdown/embed/EmbedContent.svelte");

const { default: Capture } = await import("./Capture.svelte");

const captureId = "capture:embed-recording" as IRecordId;
const first = "node:first-embed" as IRecordId;
const second = "node:second-embed" as IRecordId;
const noteRefusal =
  "The recording in this note is not saved. Save or discard it first.";
const runningRefusal =
  "A recording in this note is still running. Finish it first.";
const pausedRefusal = "A recording in this note is paused. Finish it first.";
const recordingRefusal = "Recording not saved. Keep this open and try again.";
const embedBlock = (id: IRecordId) => ({
  id,
  contentType: NodeType.EMBED,
  body: { subType: NodeType.AUDIO }
});
const refusal = () => new NoteNotStoredError({ ok: false });

function showEmbed(id: IRecordId) {
  const onUpdate = vi.fn();
  const { container, unmount } = render(EmbedContent, {
    props: {
      id,
      body: embedBlock(id).body,
      mdStore: writable({ blocks: [], params: {} }),
      onUpdate
    } as never,
    context: new Map<string, unknown>([
      [Context.CAPTURE, { id: captureId }],
      [Context.CONTENT, { publish: vi.fn() }]
    ])
  });
  const view = within(container);
  const press = async (label: string) =>
    fireEvent.click(
      within((await view.findByText(label)).parentElement!).getByRole("button")
    );
  return { view, press, onUpdate, unmount };
}

type Embed = ReturnType<typeof showEmbed>;

async function record({ view, press }: Embed, recording: Blob) {
  mocks.finishedRecordings.push(recording);
  await fireEvent.click(await view.findByRole("button", { name: "Record" }));
  await press("Start");
  await fireEvent.click(await view.findByRole("button", { name: "Finish" }));
}

async function goBack({ view }: Embed) {
  await fireEvent.click(view.getByRole("button", { name: "Go back" }));
  await get(confirmationNotification)?.confirmAction?.callback?.();
}

describe("a recording in a note that the store refused", () => {
  let capture: ActiveCaptureStore;
  let saves: MockInstance<ActiveCaptureStore["saveAudioRecording"]>;
  const firstSaveEnd = () =>
    waitFor(() =>
      expect(saves.mock.settledResults[0].type).not.toBe("incomplete")
    );

  beforeEach(() => {
    toasts.reset();
    mocks.finishedRecordings.length = 0;
    upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
    insertNodes.mockReset().mockRejectedValue(refusal());
    capture = ActiveCaptureStore.resolve(captureId);
    capture.reset();
    saves = vi.spyOn(capture, "saveAudioRecording");
    capture.update((store) => ({
      ...store,
      isAvoidSaveLeaks: true,
      body: { blocks: [embedBlock(first), embedBlock(second)] } as never
    }));
  });

  afterEach(() => {
    cleanup();
    saves.mockRestore();
    toasts.reset();
    confirmationNotification.set(undefined);
  });

  it("is offered in the same block after a save of the note, and is stored once", async () => {
    const recording = new Blob(["fake recording"]);
    const embed = showEmbed(first);
    await record(embed, recording);
    await embed.view.findByText("Save");
    expect(shownErrors()).toEqual([recordingRefusal]);

    toasts.reset();
    insertNodes.mockClear();
    expect(await capture.save()).toBe(false);
    expect(await capture.save()).toBe(false);
    expect(insertNodes).not.toHaveBeenCalled();
    expect(shownErrors()).toEqual([noteRefusal]);

    embed.unmount();
    capture.load({ body: capture.get().body } as ICapture);
    const again = showEmbed(first);
    await again.view.findByText(/0:03/);
    insertNodes.mockImplementation(async (node) => [node]);
    await again.press("Save");
    await waitFor(() => expect(again.onUpdate).toHaveBeenCalledTimes(1));

    expect(insertNodes).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
    expect(await capture.save()).toBe(true);
  });

  it("is kept apart from the recording of another embed", async () => {
    const recordings = [new Blob(["fake one"]), new Blob(["fake two"])];
    for (const [index, id] of [first, second].entries()) {
      const embed = showEmbed(id);
      await record(embed, recordings[index]);
      await embed.view.findByText("Save");
      embed.unmount();
    }

    insertNodes.mockImplementation(async (node) => [node]);
    await showEmbed(second).press("Save");
    await waitFor(() =>
      expect(Object.keys(capture.get().unsavedEmbedRecordings!)).toEqual([
        first
      ])
    );
    expect(upload.mock.calls.at(-1)?.[2]).toBe(recordings[1]);
    expect(await capture.save()).toBe(false);

    await showEmbed(first).press("Save");
    await waitFor(() =>
      expect(capture.get().unsavedEmbedRecordings).toEqual({})
    );
    expect(upload.mock.calls.at(-1)?.[2]).toBe(recordings[0]);
  });

  it("no longer holds the note once it is discarded", async () => {
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await embed.view.findByText("Save");

    await fireEvent.click(embed.view.getAllByRole("button")[0]);
    await get(confirmationNotification)?.confirmAction?.callback?.();

    await embed.view.findByRole("button", { name: "Record" });
    insertNodes.mockImplementation(async (nodes) => nodes);
    expect(await capture.save()).toBe(true);
  });

  it.each([
    ["was deleted", []],
    [
      "shows something else",
      [{ ...embedBlock(first), body: { id: "node:other" } }]
    ]
  ])("does not hold the note when its embed %s", async (_when, blocks) => {
    await expect(
      capture.saveAudioRecording(new Blob(["fake"]), 3, {
        isEmbedContext: true,
        embedBlockId: first
      })
    ).rejects.toBeInstanceOf(NoteNotStoredError);
    capture.update((store) => ({ ...store, body: { blocks } as never }));
    insertNodes.mockImplementation(async (nodes) => nodes);

    expect(await capture.save()).toBe(true);
  });

  it("stays offered when the upload of the next try fails", async () => {
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await embed.view.findByText("Save");

    upload.mockResolvedValue(undefined);
    await embed.press("Save");
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(capture.isSavingEmbedRecording(first)).toBe(false)
    );

    await embed.view.findByText("Save");
    expect(embed.onUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["stored", "stored"],
    ["stored", "refused"],
    ["refused", "stored"],
    ["refused", "refused"]
  ])(
    "stays discarded when its save ends %s, and the next one is %s",
    async (firstEnd, nextEnd) => {
      const [discarded, next] = [
        new Blob(["fake one"]),
        new Blob(["fake two"])
      ];
      let settle = () => {};
      insertNodes.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          settle = () =>
            firstEnd === "stored"
              ? resolve([{ id: "node:discarded" }])
              : reject(refusal());
        })
      );
      if (nextEnd === "stored") {
        insertNodes.mockResolvedValueOnce([{ id: "node:next" }]);
      }
      const embed = showEmbed(first);
      await record(embed, discarded);
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
      await goBack(embed);
      await record(embed, next);
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(capture.isSavingEmbedRecording(first)).toBe(false)
      );
      settle();
      await firstSaveEnd();

      const updates = embed.onUpdate.mock.calls.map(([event]) => event.detail);
      const kept = capture.get().unsavedEmbedRecordings?.[first]?.data;
      if (nextEnd === "stored") {
        expect(updates.map(({ id }) => id)).toEqual(["node:next"]);
        expect(kept).toBeUndefined();
        expect(shownErrors()).toEqual([]);
      } else {
        expect(updates).toEqual([]);
        expect(kept).toBe(next);
        await embed.view.findByText("Save");
        expect(shownErrors()).toEqual([recordingRefusal]);
      }
    }
  );

  it.each(["stored", "refused"])(
    "stays discarded when its save ends %s while the next one is recorded and saved",
    async (firstEnd) => {
      const next = new Blob(["fake two"]);
      const ends: (() => void)[] = [];
      for (const [id, end] of [
        ["node:discarded", firstEnd],
        ["node:next", "refused"]
      ]) {
        insertNodes.mockReturnValueOnce(
          new Promise((resolve, reject) => {
            ends.push(() =>
              end === "stored" ? resolve([{ id }]) : reject(refusal())
            );
          })
        );
      }
      const embed = showEmbed(first);
      await record(embed, new Blob(["fake one"]));
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
      await goBack(embed);
      await record(embed, next);
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(2));

      ends[0]();
      await firstSaveEnd();
      expect(embed.onUpdate).not.toHaveBeenCalled();
      expect(capture.isSavingEmbedRecording(first, next)).toBe(true);
      expect(await capture.save()).toBe(false);

      ends[1]();
      await embed.view.findByText("Save");
      expect(capture.get().unsavedEmbedRecordings?.[first]?.data).toBe(next);
    }
  );

  it("says what holds the note while it is running, paused and being saved, until it is stored", async () => {
    const recording = new Blob(["fake recording"]);
    let finish = () => {};
    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    insertNodes.mockImplementationOnce(
      (nodes) =>
        new Promise((resolve) => (finish = () => resolve([nodes].flat())))
    );
    const embed = showEmbed(first);
    mocks.finishedRecordings.push(recording);
    await fireEvent.click(
      await embed.view.findByRole("button", { name: "Record" })
    );
    await embed.press("Start");
    await embed.view.findByRole("button", { name: "Finish" });
    expect(await capture.save()).toBe(false);
    expect(shownErrors()).toEqual([runningRefusal]);

    await fireEvent.click(embed.view.getByRole("button", { name: "Pause" }));
    await embed.view.findByText("Resume");
    expect(await capture.save()).toBe(false);
    expect(shownErrors()).toEqual([pausedRefusal]);
    expect(insertNodes).not.toHaveBeenCalled();

    await fireEvent.click(embed.view.getByRole("button", { name: "Finish" }));
    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
    expect(await capture.save()).toBe(false);
    expect(shownErrors()).toEqual([noteRefusal]);

    finish();
    await waitFor(() => expect(embed.onUpdate).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
    embed.unmount();
    expect(await capture.save()).toBe(true);
  });

  it("no longer holds the note once a running one is given up", async () => {
    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    const embed = showEmbed(first);
    await fireEvent.click(
      await embed.view.findByRole("button", { name: "Record" })
    );
    await embed.press("Start");
    await embed.view.findByRole("button", { name: "Finish" });
    expect(await capture.save()).toBe(false);

    mocks.finishedRecordings.push(new Blob(["fake recording"]));
    await goBack(embed);
    await embed.view.findByRole("button", { name: "Record" });
    await waitFor(async () => expect(await capture.save()).toBe(true));
  });

  it("is not stored when it is discarded before its upload ends", async () => {
    let finishUpload = (_files: unknown) => {};
    upload.mockReturnValueOnce(
      new Promise((resolve) => (finishUpload = resolve))
    );
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await waitFor(() => expect(upload).toHaveBeenCalled());
    await goBack(embed);
    finishUpload([{ id: "file:fake" }]);
    await firstSaveEnd();

    expect(insertNodes).not.toHaveBeenCalled();
    expect(shownErrors()).toEqual([]);
  });

  it("holds the note in an embed whose earlier reference no longer resolves", async () => {
    const blocks = (id: string) =>
      ({ blocks: [{ ...embedBlock(first), body: { id } }] }) as never;
    capture.update((store) => ({ ...store, body: blocks("node:gone") }));
    await expect(
      capture.saveAudioRecording(new Blob(["fake"]), 3, {
        isEmbedContext: true,
        embedBlockId: first
      })
    ).rejects.toBeInstanceOf(NoteNotStoredError);
    insertNodes.mockImplementation(async (nodes) => nodes);
    expect(await capture.save()).toBe(false);
    expect(shownErrors()).toEqual([noteRefusal]);

    capture.update((store) => ({ ...store, body: blocks("node:other") }));
    expect(await capture.save()).toBe(true);
  });

  it("holds the note while it is being saved, and is not saved twice", async () => {
    let finish = (_nodes: unknown) => {};
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await embed.view.findByText("Save");
    insertNodes
      .mockClear()
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await embed.press("Save");
    embed.unmount();

    const again = showEmbed(first);
    await again.press("Save");
    expect(await capture.save()).toBe(false);
    await waitFor(() => expect(insertNodes).toHaveBeenCalled());
    finish([{ id: "node:fake" }]);
    await waitFor(() =>
      expect(capture.isSavingEmbedRecording(first)).toBe(false)
    );

    expect(insertNodes).toHaveBeenCalledTimes(1);
  });
});

it("a recording that is stored at once fills its embed and leaves the note free to save", async () => {
  upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
  insertNodes.mockReset().mockImplementation(async (nodes) => [nodes].flat());
  const capture = ActiveCaptureStore.resolve(captureId);
  capture.reset();
  capture.update((store) => ({
    ...store,
    body: { blocks: [embedBlock(first)] } as never
  }));
  const embed = showEmbed(first);
  await record(embed, new Blob(["fake recording"]));
  await waitFor(() => expect(embed.onUpdate).toHaveBeenCalledTimes(1));

  expect(embed.onUpdate.mock.calls[0][0].detail).toMatchObject({
    subType: NodeType.AUDIO
  });
  expect(await capture.save()).toBe(true);
  cleanup();
});

it("the editor of an opened draft finds the recordings of that draft", async () => {
  mocks.editorCaptureIds.length = 0;
  render(Capture, { captureId: "capture:new" as IRecordId });
  await waitFor(() => expect(mocks.openDraft).toBeDefined());

  mocks.openDraft?.({ id: captureId, body: { blocks: [embedBlock(first)] } });
  await waitFor(() => expect(mocks.editorCaptureIds).toHaveLength(2));

  expect(mocks.editorCaptureIds).toEqual(["capture:new", captureId]);
  cleanup();
});
