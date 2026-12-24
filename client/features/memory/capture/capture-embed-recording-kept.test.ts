import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  insertNodes: vi.fn(),
  upload: vi.fn(),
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
      return {
        on: (name: string, handler: (value: unknown) => void) => {
          handlers[name] = handler;
        },
        startRecording: async () => {
          isRecording = true;
          handlers["record-progress"](3000);
        },
        stopRecording: () => {
          isRecording = false;
          handlers["record-end"](mocks.finishedRecordings.shift());
        },
        isRecording: () => isRecording,
        isPaused: () => false,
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
vi.mock("@nucleum/shared-state/files/file-upload", () => ({
  fileUpload: { uploadFileV2: mocks.upload },
  isUploadFailureShown: () => false
}));
vi.mock("@nucleum/features/memory/capture/capture-location", () => ({
  resolveLocation: vi.fn(async () => undefined)
}));
vi.mock("./capture-metadata", () => ({
  parseMetadata: vi.fn(async () => undefined)
}));
vi.mock(
  "@nucleum/client/runtime/audio/audio.utils",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    convertWebMToWav: vi.fn(async (blob: Blob) => blob)
  })
);
vi.mock("./capture-persistence", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  insertCapturedNodes: mocks.insertNodes
}));

import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { Context } from "@nucleum/shared-state/app-context/app-store.type";
import {
  confirmationNotification,
  toasts
} from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { NoteNotStoredError } from "./capture-persistence";
import { ActiveCaptureStore } from "./capture.store";
import type { ICapture } from "./capture.type";

vi.stubGlobal(
  "matchMedia",
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }))
);

const { default: EmbedContent } =
  await import("@nucleum/features/memory/markdown/embed/EmbedContent.svelte");

const { default: Capture } = await import("./Capture.svelte");

const captureId = "capture:embed-recording" as IRecordId;
const first = "node:first-embed" as IRecordId;
const second = "node:second-embed" as IRecordId;
const noteRefusal =
  "The recording in this note is not saved. Save or discard it first.";
const recordingRefusal = "Recording not saved. Keep this open and try again.";
const embedBlock = (id: IRecordId) => ({
  id,
  contentType: NodeType.EMBED,
  body: { subType: NodeType.AUDIO }
});
const refusal = () => new NoteNotStoredError({ ok: false });
const shownErrors = () =>
  get(toasts)
    .filter((toast) => toast.type === AlertType.ERROR)
    .map((toast) => toast.message);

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

describe("a recording in a note that the store refused", () => {
  let capture: ActiveCaptureStore;

  beforeEach(() => {
    toasts.reset();
    mocks.finishedRecordings.length = 0;
    mocks.upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
    mocks.insertNodes.mockReset().mockRejectedValue(refusal());
    capture = ActiveCaptureStore.resolve(captureId);
    capture.reset();
    capture.update((store) => ({
      ...store,
      isAvoidSaveLeaks: true,
      body: { blocks: [embedBlock(first), embedBlock(second)] } as never
    }));
  });

  afterEach(() => {
    cleanup();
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
    mocks.insertNodes.mockClear();
    expect(await capture.save()).toBe(false);
    expect(await capture.save()).toBe(false);
    expect(mocks.insertNodes).not.toHaveBeenCalled();
    expect(shownErrors()).toEqual([noteRefusal]);

    embed.unmount();
    capture.load({ body: capture.get().body } as ICapture);
    const again = showEmbed(first);
    await again.view.findByText(/0:03/);
    mocks.insertNodes.mockImplementation(async (node) => [node]);
    await again.press("Save");
    await waitFor(() => expect(again.onUpdate).toHaveBeenCalledTimes(1));

    expect(mocks.insertNodes).toHaveBeenCalledTimes(1);
    expect(mocks.upload.mock.calls.at(-1)?.[2]).toBe(recording);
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

    mocks.insertNodes.mockImplementation(async (node) => [node]);
    await showEmbed(second).press("Save");
    await waitFor(() =>
      expect(Object.keys(capture.get().unsavedEmbedRecordings!)).toEqual([
        first
      ])
    );
    expect(mocks.upload.mock.calls.at(-1)?.[2]).toBe(recordings[1]);
    expect(await capture.save()).toBe(false);

    await showEmbed(first).press("Save");
    await waitFor(() =>
      expect(capture.get().unsavedEmbedRecordings).toEqual({})
    );
    expect(mocks.upload.mock.calls.at(-1)?.[2]).toBe(recordings[0]);
  });

  it("no longer holds the note once it is discarded", async () => {
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await embed.view.findByText("Save");

    await fireEvent.click(embed.view.getAllByRole("button")[0]);
    await get(confirmationNotification)?.confirmAction?.callback?.();

    await embed.view.findByRole("button", { name: "Record" });
    mocks.insertNodes.mockImplementation(async (nodes) => nodes);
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
    mocks.insertNodes.mockImplementation(async (nodes) => nodes);

    expect(await capture.save()).toBe(true);
  });

  it("stays offered when the upload of the next try fails", async () => {
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await embed.view.findByText("Save");

    mocks.upload.mockResolvedValue(undefined);
    await embed.press("Save");
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(capture.isSavingEmbedRecording(first)).toBe(false)
    );

    await embed.view.findByText("Save");
    expect(embed.onUpdate).not.toHaveBeenCalled();
  });

  it("holds the note while it is being saved, and is not saved twice", async () => {
    let finish = (_nodes: unknown) => {};
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await embed.view.findByText("Save");
    mocks.insertNodes
      .mockClear()
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await embed.press("Save");
    embed.unmount();

    const again = showEmbed(first);
    await again.press("Save");
    expect(await capture.save()).toBe(false);
    await waitFor(() => expect(mocks.insertNodes).toHaveBeenCalled());
    finish([{ id: "node:fake" }]);
    await waitFor(() =>
      expect(capture.isSavingEmbedRecording(first)).toBe(false)
    );

    expect(mocks.insertNodes).toHaveBeenCalledTimes(1);
  });
});

it("a recording that is stored at once fills its embed and leaves the note free to save", async () => {
  mocks.upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
  mocks.insertNodes
    .mockReset()
    .mockImplementation(async (nodes) => [nodes].flat());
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
