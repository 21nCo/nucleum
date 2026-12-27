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
  resizeObserver: vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  ),
  finishedRecordings: [] as Blob[],
  editorCaptureIds: [] as string[],
  exportImage: vi.fn(),
  storedNodes: undefined as
    | undefined
    | { query: () => unknown; signal: () => unknown; mutate?: () => unknown },
  openDraft: undefined as undefined | ((draft: unknown) => void)
}));

vi.mock("$app/stores", async () => {
  const { writable } = await import("svelte/store");
  return { page: writable({ url: new URL("https://example.com/") }) };
});
vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const datafn = new Proxy(original.datafn, {
    get: (target, key) =>
      (key === "node" && mocks.storedNodes) || Reflect.get(target, key)
  });
  return { ...original, datafn };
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
      exportImage: mocks.exportImage,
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
    backInTrail: vi.fn(() => true),
    closeResource: vi.fn(),
    minimizeFullScreen: vi.fn(),
    openResource: vi.fn(),
    toggleSearchParam: vi.fn()
  }
}));

import { insertNodes, shownErrors, upload } from "./capture-refusal.test.setup";
import { convertWebMToWav } from "@nucleum/client/runtime/audio/audio.utils";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { Context } from "@nucleum/shared-state/app-context/app-store.type";
import { PlayActionState } from "@nucleum/shared-state/events/event.enum";
import { isUploadFailureShown } from "@nucleum/shared-state/files/file-upload";
import {
  confirmationNotification,
  toasts
} from "@nucleum/shared-state/notifications/notification.store";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureProductConfigHost } from "@nucleum/shared-state/product/product-config-host";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { navigation } from "@nucleum/shell/navigation/navigation";
import {
  closeTopBarLayer,
  closeTopLayer
} from "@nucleum/shell/navigation/top-layer";
import { page } from "$app/stores";
import { NoteNotStoredError } from "./capture-persistence";
import { ActiveCaptureStore } from "./capture.store";
import type { ICapture } from "./capture.type";
import {
  BlockAction,
  type IBlock
} from "@nucleum/features/memory/markdown/md.type";
import {
  getMdStore,
  type MdStoreType
} from "@nucleum/features/memory/markdown/markdown.store";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { mount, tick, unmount } from "svelte";

const { default: EmbedContent } =
  await import("@nucleum/features/memory/markdown/embed/EmbedContent.svelte");

const { default: Markdown } =
  await import("@nucleum/features/memory/markdown/Markdown.svelte");
const { default: NodularMarkdown } =
  await import("@nucleum/features/memory/markdown/NodularMarkdown.svelte");
const { default: Capture } = await import("./Capture.svelte");
const { default: PortraitBackControl } =
  await import("@nucleum/shell/navigation/PortraitBackControl.svelte");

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
const storedAudio = { id: "node:fake", contentType: NodeType.AUDIO };
const refusal = () => new NoteNotStoredError({ ok: false });

beforeEach(() => {
  mocks.exportImage
    .mockReset()
    .mockResolvedValue([new Blob(["fake waveform"])]);
});

function showEmbed(id: IRecordId, embeddedId?: string) {
  const onUpdate = vi.fn();
  const editor = (body: object) => ({
    blocks: [{ ...embedBlock(id), body }],
    params: {}
  });
  const body = { ...embedBlock(id).body, id: embeddedId };
  const mdStore = writable(editor(body));
  const { container, unmount, rerender } = render(EmbedContent, {
    props: {
      id,
      body,
      mdStore,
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
  const turnInto = (subType: NodeType) => {
    mdStore.set(editor({ subType }));
    return rerender({ body: { subType } });
  };
  return { view, press, onUpdate, unmount, turnInto };
}

type Embed = ReturnType<typeof showEmbed>;

async function record({ view, press }: Embed, recording: Blob) {
  mocks.finishedRecordings.push(recording);
  if (!view.queryByText("Start")) {
    await fireEvent.click(await view.findByRole("button", { name: "Record" }));
  }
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

  it("rejects Clear in Capture until the refused recording is saved", async () => {
    const captureView = render(Capture, { captureId });
    const embed = showEmbed(first);
    const recording = new Blob(["fake recording"]);
    await record(embed, recording);
    await embed.view.findByText("Save");

    await fireEvent.click(
      await captureView.findByRole("button", { name: "Clear" })
    );
    expect(shownErrors()).toContain(noteRefusal);
    expect(capture.get().body).toMatchObject({
      blocks: expect.arrayContaining([expect.objectContaining({ id: first })])
    });

    insertNodes.mockImplementation(async (node) => [node]);
    await embed.press("Save");
    await waitFor(() => expect(embed.onUpdate).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);

    await fireEvent.click(captureView.getByRole("button", { name: "Clear" }));
    await waitFor(() =>
      expect(captureView.queryByRole("button", { name: "Clear" })).toBeNull()
    );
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
    ["does not hold the note when its embed was deleted", [], true],
    [
      "holds the note when its embed shows something else",
      [{ ...embedBlock(first), body: { id: "node:other" } }],
      false
    ]
  ])("%s", async (_what, blocks, isSaved) => {
    await expect(
      capture.saveAudioRecording(new Blob(["fake"]), 3, {
        isEmbedContext: true,
        embedBlockId: first
      })
    ).rejects.toBeInstanceOf(NoteNotStoredError);
    capture.update((store) => ({ ...store, body: { blocks } as never }));
    insertNodes.mockImplementation(async (nodes) => nodes);

    expect(await capture.save()).toBe(isSaved);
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

  it("is never saved when it is discarded before its waveform is ready", async () => {
    let finishWaveform = (_images: Blob[]) => {};
    mocks.exportImage.mockReturnValueOnce(
      new Promise((resolve) => (finishWaveform = resolve))
    );
    const next = new Blob(["fake two"]);
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake one"]));
    expect(await capture.save()).toBe(false);
    toasts.reset();
    await goBack(embed);

    let refuse = () => {};
    insertNodes.mockReturnValueOnce(
      new Promise((_resolve, reject) => (refuse = () => reject(refusal())))
    );
    await record(embed, next);
    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
    finishWaveform([new Blob(["fake waveform"])]);
    await firstSaveEnd();
    refuse();
    await embed.view.findByText("Save");

    expect(upload.mock.calls.map(([, , data]) => data)).toEqual([next]);
    expect(capture.get().unsavedEmbedRecordings?.[first]?.data).toBe(next);
    expect(shownErrors()).toEqual([recordingRefusal]);
  });

  it.each([
    [
      "its upload fails",
      () => upload.mockRejectedValueOnce(new Error("fake")),
      []
    ],
    [
      "its upload returns no file",
      () => upload.mockResolvedValueOnce(undefined),
      [recordingRefusal]
    ],
    [
      "its conversion fails",
      () =>
        vi.mocked(convertWebMToWav).mockRejectedValueOnce(new Error("fake")),
      [recordingRefusal]
    ]
  ])(
    "is offered again and holds the note when %s, and is stored once",
    async (_when, fail, messages) => {
      fail();
      vi.mocked(isUploadFailureShown).mockReturnValueOnce(!messages.length);
      const recording = new Blob(["fake recording"]);
      const embed = showEmbed(first);
      await record(embed, recording);
      await embed.view.findByText("Save");
      expect(shownErrors()).toEqual(messages);
      expect(embed.onUpdate).not.toHaveBeenCalled();
      expect(insertNodes).not.toHaveBeenCalled();
      expect(await capture.save()).toBe(false);
      expect(shownErrors()).toContain(noteRefusal);

      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      await embed.press("Save");
      await waitFor(() => expect(embed.onUpdate).toHaveBeenCalledTimes(1));
      expect(insertNodes).toHaveBeenCalledTimes(1);
      expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
      expect(await capture.save()).toBe(true);
    }
  );

  describe("in an embed whose earlier audio resolves again", () => {
    const earlier = {
      id: "node:earlier",
      contentType: NodeType.AUDIO,
      label: "Fake earlier audio"
    };
    beforeEach(() => {
      mocks.storedNodes = {
        query: async () => ({ data: [earlier] }),
        signal: () => ({
          get: () => [earlier],
          subscribe: () => () => undefined
        })
      };
      const body = { ...embedBlock(first).body, id: earlier.id };
      capture.update((store) => ({
        ...store,
        body: { blocks: [{ ...embedBlock(first), body }] } as never
      }));
    });

    afterEach(() => {
      mocks.storedNodes = undefined;
    });

    it.each(["saved", "discarded"])(
      "is still offered, can be %s and never replaces that audio",
      async (end) => {
        await expect(
          capture.saveAudioRecording(new Blob(["fake"]), 3, {
            isEmbedContext: true,
            embedBlockId: first
          })
        ).rejects.toBeInstanceOf(NoteNotStoredError);
        const embed = showEmbed(first, earlier.id);
        await embed.view.findByText("Save");
        expect(embed.view.queryByText(earlier.label)).toBeNull();
        expect(await capture.save()).toBe(false);

        insertNodes.mockImplementation(async (nodes) => [nodes].flat());
        if (end === "saved") {
          await embed.press("Save");
          await waitFor(() =>
            expect(capture.get().unsavedEmbedRecordings).toEqual({})
          );
          expect(insertNodes).toHaveBeenCalledTimes(2);
          await embed.view.findByText(earlier.label);
          expect(embed.onUpdate).not.toHaveBeenCalled();
        } else {
          await fireEvent.click(embed.view.getAllByRole("button")[0]);
          await get(confirmationNotification)?.confirmAction?.callback?.();
          await embed.view.findByText(earlier.label);
          expect(embed.onUpdate).not.toHaveBeenCalled();
        }
        expect(await capture.save()).toBe(true);
      }
    );
  });

  describe("when its Capture is closed from outside", () => {
    const closing = [
      navigation.backInTrail,
      navigation.closeResource,
      navigation.minimizeFullScreen,
      navigation.toggleSearchParam
    ].map((close) => vi.mocked(close));
    const closed = () =>
      closing.reduce((count, close) => count + close.mock.calls.length, 0);

    async function open(search: string, accessMode: AccessMode) {
      window.history.replaceState(null, "", `/${search}`);
      (page as unknown as { set: (value: unknown) => void }).set({
        url: new URL(window.location.href)
      });
      const view = render(Capture, { captureId, accessMode });
      await waitFor(() =>
        expect(navigation.toggleSearchParam).toHaveBeenCalled()
      );
      closing.forEach((close) => close.mockClear());
      return view;
    }

    async function goBackInPortrait() {
      configureProductConfigHost({
        appMenu: [],
        appMenuPt: [],
        homePath: "home",
        homePathPt: "mobilehome"
      });
      configureCommandHost({
        resolveAction: () => null,
        runAction: vi.fn(),
        runResourceAction: vi.fn()
      });
      const { container, unmount } = render(PortraitBackControl);
      await fireEvent.click(within(container).getByRole("button"));
      unmount();
    }

    afterEach(() => {
      window.history.replaceState(null, "", "/");
    });

    const ways = [
      ["Escape", "?overlay=capture", AccessMode.OVERLAY, () => closeTopLayer()],
      ["Escape", "?panel=capture", AccessMode.PANEL, () => closeTopLayer()],
      ["Escape", "?page=capture", AccessMode.PAGE, () => closeTopLayer()],
      [
        "Escape in full screen",
        "?page=capture&max=true&maxOpened=true",
        AccessMode.PAGE,
        () => closeTopLayer()
      ],
      [
        "the top bar close button",
        "?overlay=capture",
        AccessMode.OVERLAY,
        () => closeTopBarLayer()
      ],
      [
        "the portrait back control",
        "?overlay=capture",
        AccessMode.OVERLAY,
        () => goBackInPortrait()
      ]
    ] as const;

    it.each(ways)(
      "stays open on %s with %s until it is discarded",
      async (_way, search, accessMode, close) => {
        await open(search, accessMode);
        await keepRecording();

        await close();
        expect(closed()).toBe(0);
        expect(shownErrors()).toEqual([noteRefusal]);

        capture.discardEmbedRecording(first);
        await close();
        expect(closed()).toBe(1);
      }
    );

    it.each([
      [PlayActionState.RUNNING, runningRefusal],
      [PlayActionState.PAUSED, pausedRefusal],
      [PlayActionState.STOPPED, noteRefusal]
    ])("stays open while its recorder is %s", async (state, message) => {
      await open("?overlay=capture", AccessMode.OVERLAY);
      const release = capture.holdForEmbedRecorder(state);

      expect(closeTopLayer()).toBeUndefined();
      expect(shownErrors()).toEqual([message]);

      release();
      expect(closeTopLayer()).toBe("overlay");
    });

    it("leaves other layers and a Capture that is gone alone", async () => {
      const view = await open("?overlay=capture", AccessMode.PAGE);
      await keepRecording();
      expect(closeTopLayer()).toBe("overlay");

      window.history.replaceState(null, "", "/?page=capture");
      expect(closeTopLayer()).toBeUndefined();
      view.unmount();
      expect(closeTopLayer()).toBe("page");
    });
  });

  describe("in an embed that got other audio later", () => {
    const other = {
      id: "node:other-audio" as IRecordId,
      contentType: NodeType.AUDIO,
      label: "Fake other audio"
    };
    const line = /An earlier recording made here is not saved/;
    const waits = /The note waits until you save or discard it/;
    const failed = /The earlier recording could not be saved. Try again/;
    const showOther = () =>
      capture.update((store) => ({
        ...store,
        body: {
          blocks: [
            {
              ...embedBlock(first),
              body: { ...embedBlock(first).body, id: other.id }
            }
          ]
        } as never
      }));

    beforeEach(() => {
      mocks.storedNodes = {
        query: async () => ({ data: [other] }),
        signal: () => ({
          get: () => [other],
          subscribe: () => () => undefined
        })
      };
    });

    afterEach(() => {
      mocks.storedNodes = undefined;
    });

    async function showReplaced(recording = new Blob(["fake"])) {
      await keepRecording(recording);
      showOther();
      const embed = showEmbed(first, other.id);
      await embed.view.findByText(other.label);
      return embed;
    }

    it("is offered below that audio and holds the note", async () => {
      const { view } = await showReplaced();

      expect(view.getByRole("status").textContent).toMatch(line);
      expect(view.getByRole("status").textContent).toMatch(waits);
      expect(await capture.save()).toBe(false);
      expect(shownErrors()).toEqual([noteRefusal]);
      expect(view.getByText(other.label)).toBeTruthy();
    });

    it("stays when its save fails, and is then stored without filling the block", async () => {
      const recording = new Blob(["fake"]);
      const { view, onUpdate } = await showReplaced(recording);
      const save = () =>
        fireEvent.click(view.getByRole("button", { name: "Save" }));

      await save();
      await waitFor(() =>
        expect(view.getByRole("status").textContent).toMatch(failed)
      );
      expect(capture.get().unsavedEmbedRecordings?.[first]?.data).toBe(
        recording
      );
      expect(await capture.save()).toBe(false);

      insertNodes.mockClear();
      expect(shownErrors()).toEqual([noteRefusal]);

      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      await save();
      await waitFor(() => expect(view.queryByRole("status")).toBeNull());
      await waitFor(() => expect(shownErrors()).toEqual([]));
      expect(insertNodes).toHaveBeenCalledTimes(1);
      expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
      expect(onUpdate).not.toHaveBeenCalled();
      expect(view.getByText(other.label)).toBeTruthy();
      expect(await capture.save()).toBe(true);
    });

    it("names its Save button and tells that it is being saved", async () => {
      const { view } = await showReplaced();
      const save = holdInsert();
      await fireEvent.click(view.getByRole("button", { name: "Save" }));

      await waitFor(() =>
        expect(view.getByRole("status").textContent).toMatch(/Saving/)
      );
      expect(view.getByRole("button", { name: "Save" })).toBeTruthy();
      save();
      await waitFor(() => expect(view.queryByRole("status")).toBeNull());
    });

    it("asks before it is discarded", async () => {
      const { view, onUpdate } = await showReplaced();

      await fireEvent.click(view.getByRole("button", { name: "Discard" }));
      expect(view.getByRole("status").textContent).toMatch(line);
      expect(get(confirmationNotification)?.message).toBe(
        "You will lose your recording."
      );

      await get(confirmationNotification)?.confirmAction?.callback?.();
      await waitFor(() => expect(view.queryByRole("status")).toBeNull());
      expect(onUpdate).not.toHaveBeenCalled();
      insertNodes.mockImplementation(async (nodes) => nodes);
      expect(await capture.save()).toBe(true);
    });

    it("does not fill the block when that audio came during its save", async () => {
      let store: (nodes: unknown) => void = () => undefined;
      insertNodes.mockReturnValue(
        new Promise((resolve) => {
          store = resolve;
        })
      );
      const embed = showEmbed(first);
      await record(embed, new Blob(["fake recording"]));
      await waitFor(() => expect(insertNodes).toHaveBeenCalledOnce());

      showOther();
      store([{ id: "node:earlier-recording" }]);
      await firstSaveEnd();

      expect(embed.onUpdate).not.toHaveBeenCalled();
      expect(capture.get().unsavedEmbedRecordings).toEqual({});
    });

    it("stays below that audio when the stored draft is loaded", async () => {
      await showReplaced();
      loadStored(blocksNow());

      expect(
        capture.get().unsavedEmbedRecordings?.[first]?.embeddedId
      ).toBeUndefined();
    });

    it("is offered below audio that comes with the loaded draft", async () => {
      await keepRecording();
      loadStored([
        {
          ...embedBlock(first),
          body: { ...embedBlock(first).body, id: other.id }
        }
      ]);

      const { view } = showEmbed(first, other.id);
      await view.findByText(other.label);
      expect(view.getByRole("status").textContent).toMatch(line);
    });

    it("is offered below that audio in a saved note", async () => {
      const noteId = "node:fake-note";
      const noteCapture = ActiveCaptureStore.resolve(
        `${noteId}capture` as IRecordId
      );
      const show = (id?: string) => {
        const props = {
          id: first,
          body: { ...embedBlock(first).body, id },
          mdStore: writable({ blocks: [], params: {} }),
          onUpdate: vi.fn()
        };
        const { container } = render(EmbedContent, {
          props: props as never,
          context: new Map<string, unknown>([
            [Context.NODE, { id: noteId }],
            [Context.CONTENT, { publish: vi.fn() }]
          ])
        });
        return { view: within(container), onUpdate: props.onUpdate };
      };
      show();
      await expect(
        noteCapture.saveAudioRecording(new Blob(["fake"]), 3, {
          isEmbedContext: true,
          embedBlockId: first
        })
      ).rejects.toBeInstanceOf(NoteNotStoredError);
      cleanup();

      const { view, onUpdate } = show(other.id);
      await view.findByText(other.label);
      expect(view.getByRole("status").textContent).toMatch(line);
      expect(view.getByRole("status").textContent).not.toMatch(waits);

      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      await fireEvent.click(view.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(view.queryByRole("status")).toBeNull());
      expect(onUpdate).not.toHaveBeenCalled();
    });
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

  const keepRecording = (recording = new Blob(["fake"])) =>
    expect(
      capture.saveAudioRecording(recording, 3, {
        isEmbedContext: true,
        embedBlockId: first
      })
    ).rejects.toBeInstanceOf(NoteNotStoredError);
  const blocksNow = () => (capture.get().body as { blocks: IBlock[] }).blocks;
  const text = {
    id: "node:fake-text" as IRecordId,
    contentType: NodeType.SIMPLE_TEXT,
    body: "Fake text"
  };
  const holdInsert = () => {
    let store = () => {};
    insertNodes.mockReturnValueOnce(
      new Promise((resolve) => (store = () => resolve([storedAudio])))
    );
    return () => store();
  };
  const loadStored = (blocks?: unknown[]) =>
    capture.load({ body: blocks && { blocks } } as never);

  it.each([
    ["has other blocks", [text, embedBlock(second)], [text.id, first, second]],
    ["has no body yet", undefined, [first]]
  ])(
    "comes back with its embed when the stored draft %s",
    async (_when, stored, expected) => {
      const blocks = [text, embedBlock(first), embedBlock(second)];
      capture.update((store) => ({ ...store, body: { blocks } as never }));
      const recording = new Blob(["fake recording"]);
      await keepRecording(recording);
      loadStored(stored);

      expect(blocksNow().map(({ id }) => id)).toEqual(expected);
      expect(await capture.save()).toBe(false);
      expect(shownErrors()).toEqual([noteRefusal]);
      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      await showEmbed(first).press("Save");
      await waitFor(() =>
        expect(capture.get().unsavedEmbedRecordings).toEqual({})
      );
      expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
      expect(await capture.save()).toBe(true);
    }
  );

  it.each([
    ["text", { ...text, id: first }],
    ["an empty line", { ...text, id: first, body: "" }],
    ["an embed without a subtype", { ...embedBlock(first), body: {} }],
    [
      "an image embed",
      { ...embedBlock(first), body: { subType: NodeType.IMAGE } }
    ]
  ])(
    "is offered at once in an embed of its own when the stored draft has its block as %s",
    async (_what, stored) => {
      const recording = new Blob(["fake recording"]);
      await keepRecording(recording);
      loadStored([stored, embedBlock(second)]);

      const [kept, own, next] = blocksNow();
      expect([kept, next]).toEqual([stored, embedBlock(second)]);
      expect(own).toEqual(embedBlock(own.id));
      const embed = showEmbed(own.id);
      await embed.view.findByText("Save");

      const blocks = [own, next];
      capture.update((store) => ({ ...store, body: { blocks } as never }));
      expect(await capture.save()).toBe(false);
      expect(blocksNow()).toEqual(blocks);

      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      await embed.press("Save");
      await waitFor(() => expect(embed.onUpdate).toHaveBeenCalledTimes(1));
      expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
      expect(await capture.save()).toBe(true);
    }
  );

  it.each(["refused", "discarded", "stored"])(
    "follows its save into that embed when the draft is loaded before it is %s",
    async (end) => {
      const link = vi.spyOn(capture, "addMentionLink").mockResolvedValue();
      const recording = new Blob(["fake recording"]);
      let refuse = () => {};
      let finish = () => {};
      insertNodes.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          refuse = () => reject(refusal());
          finish = () => resolve([storedAudio]);
        })
      );
      const embed = showEmbed(first);
      await record(embed, recording);
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
      embed.unmount();
      loadStored([{ ...text, id: first }]);

      const own = blocksNow()[1];
      const again = showEmbed(own.id);
      await again.view.findByText("Saving...");
      expect(await capture.save()).toBe(false);
      if (end === "discarded") {
        await fireEvent.click(again.view.getByRole("button"));
        await get(confirmationNotification)?.confirmAction?.callback?.();
      }
      if (end === "stored") finish();
      else refuse();
      await firstSaveEnd();

      if (end === "refused") await again.view.findByText("Save");
      expect(capture.get().unsavedEmbedRecordings?.[own.id]?.data).toBe(
        end === "refused" ? recording : undefined
      );
      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      expect(await capture.save()).toBe(end !== "refused");
      expect(blocksNow()[1].body).toEqual(
        end === "stored"
          ? { subType: NodeType.AUDIO, id: "node:fake" }
          : { subType: NodeType.AUDIO }
      );
      expect(link).toHaveBeenCalledTimes(end === "stored" ? 1 : 0);
      link.mockRestore();
      expect(embed.onUpdate).not.toHaveBeenCalled();
    }
  );

  it("fills an embed of the draft that is not shown yet", async () => {
    const save = holdInsert();
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
    embed.unmount();
    loadStored([{ ...text, id: first }]);
    save();
    await firstSaveEnd();

    expect(blocksNow()[1].body).toMatchObject({ id: "node:fake" });
    expect(embed.onUpdate).not.toHaveBeenCalled();
  });

  it("fills its block of the draft when it is shown again elsewhere", async () => {
    const save = holdInsert();
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
    embed.unmount();
    const again = showEmbed(first);
    await again.view.findByText("Saving...");
    save();

    await waitFor(() =>
      expect(blocksNow()[0].body).toMatchObject({ id: "node:fake" })
    );
    expect(embed.onUpdate).not.toHaveBeenCalled();
  });

  const below = { ...text, id: "node:fake-below" as IRecordId, body: "Below" };
  const otherAudio = {
    ...embedBlock(second),
    body: { subType: NodeType.AUDIO, id: "node:other-audio" }
  };

  it.each([
    [
      "the block is turned into text",
      (editor: MdStoreType) =>
        editor.alterBlock({
          action: BlockAction.CONVERT,
          blockId: first,
          data: { toType: NodeType.SIMPLE_TEXT }
        }),
      [text, { id: first, contentType: NodeType.SIMPLE_TEXT, body: "" }, below]
    ],
    [
      "the block is turned into an image",
      (editor: MdStoreType) =>
        editor.alterBlock({
          action: BlockAction.CONVERT,
          blockId: first,
          data: { toType: NodeType.IMAGE }
        }),
      [
        text,
        { ...embedBlock(first), body: { subType: NodeType.IMAGE } },
        below
      ]
    ],
    [
      "the block is deleted",
      (editor: MdStoreType) => editor.deleteBlock(first, { isPreventFocus: true }),
      [text, below]
    ],
    [
      "the block is deleted above other audio",
      (editor: MdStoreType) => {
        editor.update((store) => ({
          ...store,
          blocks: [text, embedBlock(first), otherAudio] as never
        }));
        editor.deleteBlock(first, { isPreventFocus: true });
      },
      [text, otherAudio]
    ],
    [
      "nothing changes",
      () => undefined,
      [
        text,
        {
          ...embedBlock(first),
          body: { subType: NodeType.AUDIO, id: "node:fake" }
        },
        below
      ]
    ],
    [
      "the editor closes",
      () => cleanup(),
      [
        text,
        {
          ...embedBlock(first),
          body: { subType: NodeType.AUDIO, id: "node:fake" }
        },
        below
      ]
    ]
  ])(
    "leaves the other blocks of the editor alone when %s during its save",
    async (_when, change, expected) => {
      const save = holdInsert();
      const id = `editor-${_when}`;
      const { container } = render(Markdown, {
        props: {
          id,
          md: { blocks: [text, embedBlock(first), below] }
        } as never,
        context: new Map<string, unknown>([
          [Context.CAPTURE, { id: captureId }],
          [Context.CONTENT, { publish: vi.fn() }]
        ])
      });
      const view = within(container);
      const press = async (label: string) =>
        fireEvent.click(
          within((await view.findByText(label)).parentElement!).getByRole(
            "button"
          )
        );
      await record({ view, press } as Embed, new Blob(["fake recording"]));
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));

      const editor = getMdStore(id);
      change(editor);
      await tick();
      save();
      await firstSaveEnd();
      await tick();

      expect(get(editor).blocks).toEqual(expected);
      expect(capture.get().unsavedEmbedRecordings).toEqual({});
    }
  );

  describe("in a saved note that is open in two panes", () => {
    const noteId = "node:fake-split-note";
    let made = 0;

    function openPane(name: string) {
      const id = `pane-${name}`;
      const onChange = vi.fn();
      const { container, unmount } = render(Markdown, {
        props: {
          id,
          md: { blocks: [embedBlock(first), below] },
          onChange
        } as never,
        context: new Map<string, unknown>([
          [Context.NODE, { id: noteId }],
          [Context.CONTENT, { publish: vi.fn() }]
        ])
      });
      const view = within(container);
      const press = async (label: string) =>
        fireEvent.click(
          within((await view.findByText(label)).parentElement!).getByRole(
            "button"
          )
        );
      const audio = () => {
        const [block] = get(getMdStore(id)).blocks;
        return (block.body as { id?: string }).id;
      };
      return { pane: { view, press } as Embed, audio, onChange, unmount };
    }

    beforeEach(() => {
      made = 0;
      insertNodes.mockImplementation(async () => [
        { id: `node:recording-${++made}`, contentType: NodeType.AUDIO }
      ]);
    });

    it("fills the pane it was made in", async () => {
      const [left, right] = [openPane("left"), openPane("right")];
      await record(left.pane, new Blob(["fake one"]));

      await waitFor(() => expect(left.audio()).toBe("node:recording-1"));
      expect(right.audio()).toBeUndefined();
    });

    it("writes it into the note when the note is opened again during the save", async () => {
      const save = holdInsert();
      const closed = openPane("closed");
      await record(closed.pane, new Blob(["fake recording"]));
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
      closed.unmount();
      const opened = openPane("opened");
      await opened.pane.view.findByText("Saving...");
      closed.onChange.mockClear();
      save();

      await waitFor(() => expect(closed.onChange).toHaveBeenCalledTimes(1));
      expect(closed.onChange.mock.calls[0][0].detail).toMatchObject({
        source: first,
        body: { subType: NodeType.AUDIO, id: storedAudio.id }
      });
    });

    it("never replaces the recording that the other pane already made", async () => {
      const [left, right] = [openPane("first"), openPane("next")];
      await record(left.pane, new Blob(["fake one"]));
      await waitFor(() =>
        expect([left, right].filter((pane) => pane.audio())).toHaveLength(1)
      );
      const [filled, empty] = left.audio() ? [left, right] : [right, left];
      await record(empty.pane, new Blob(["fake two"]));
      await waitFor(() => expect(made).toBe(2));
      await empty.pane.view.findByRole("button", { name: "Record" });

      expect(filled.audio()).toBe("node:recording-1");
      expect(empty.audio()).toBeUndefined();
    });
  });

  it("fills its block of the draft while another heading is focused", async () => {
    const heading = (id: string) => ({
      id: id as IRecordId,
      contentType: NodeType.HEADING1,
      label: id
    });
    const blocks = [heading("node:one"), embedBlock(first), heading("node:two")];
    capture.update((store) => ({ ...store, body: { blocks } as never }));
    const save = holdInsert();
    const target = document.body.appendChild(document.createElement("div"));
    const editor = mount(NodularMarkdown, {
      target,
      props: {
        isNodular: true,
        mdId: captureId,
        params: { isPreventFocusOnLoad: true },
        get md() {
          return capture.get().body as never;
        },
        set md(body) {
          capture.update((store) => ({ ...store, body }));
        }
      } as never,
      context: new Map<string, unknown>([
        [Context.CAPTURE, { id: captureId }],
        [Context.CONTENT, { publish: vi.fn() }]
      ])
    }) as unknown as { focus: (id: string) => void; unFocus: () => void };
    const view = within(target);
    const press = async (label: string) =>
      fireEvent.click(
        within((await view.findByText(label)).parentElement!).getByRole(
          "button"
        )
      );
    await record({ view, press } as Embed, new Blob(["fake recording"]));
    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));

    editor.focus("node:two");
    await tick();
    expect(get(getMdStore(captureId)).blocks.map(({ id }) => id)).toEqual([
      "node:two"
    ]);
    save();
    await firstSaveEnd();
    editor.unFocus();
    await tick();

    const filled = { subType: NodeType.AUDIO, id: "node:fake" };
    expect(blocksNow()[1].body).toEqual(filled);
    expect(get(getMdStore(captureId)).blocks[1].body).toEqual(filled);
    await unmount(editor);
    target.remove();
  });

  it("is kept when its save fails after another view recorded in the same block", async () => {
    const recordings = [new Blob(["fake one"]), new Blob(["fake two"])];
    const refusals: (() => void)[] = [];
    insertNodes.mockImplementation(
      () =>
        new Promise((_resolve, reject) =>
          refusals.push(() => reject(refusal()))
        )
    );
    const views = [showEmbed(first), showEmbed(first)];
    for (const { view, press } of views) {
      await fireEvent.click(await view.findByRole("button", { name: "Record" }));
      await press("Start");
      await view.findByRole("button", { name: "Finish" });
    }
    for (const [index, { view }] of views.entries()) {
      mocks.finishedRecordings.push(recordings[index]);
      await fireEvent.click(view.getByRole("button", { name: "Finish" }));
      await waitFor(() => expect(refusals).toHaveLength(index + 1));
    }
    refusals.forEach((refuse) => refuse());
    await waitFor(() =>
      expect(saves.mock.settledResults.map(({ type }) => type)).toEqual([
        "rejected",
        "rejected"
      ])
    );

    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    const kept: (Blob | undefined)[] = [];
    for (const _recording of recordings) {
      kept.push(capture.get().unsavedEmbedRecordings?.[first]?.data);
      expect(await capture.save()).toBe(false);
      capture.discardEmbedRecording(first);
    }
    expect(new Set(kept)).toEqual(new Set(recordings));
    views.forEach(({ unmount }) => unmount());
    expect(await capture.save()).toBe(true);
  });

  it("offers the next recording at once when the first of two is discarded", async () => {
    await keepRecording(new Blob(["fake one"]));
    await keepRecording(new Blob(["fake two"]));
    const { view } = showEmbed(first);
    const discard = async () => {
      await fireEvent.click(view.getAllByRole("button")[0]);
      await get(confirmationNotification)?.confirmAction?.callback?.();
      await tick();
    };
    await view.findByText("Save");

    await discard();
    expect(view.queryByText("Save")).not.toBeNull();
    await discard();
    expect(view.queryByText("Save")).toBeNull();
    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    expect(await capture.save()).toBe(true);
  });

  it.each(["stored", "refused"])(
    "leaves the next recording alone when its try is %s while the question to discard it is open",
    async (end) => {
      const next = new Blob(["fake two"]);
      const offered = () => capture.get().unsavedEmbedRecordings?.[first]?.data;
      await keepRecording(new Blob(["fake one"]));
      await keepRecording(next);
      const { view, press } = showEmbed(first);
      await view.findByText("Save");
      let endTry = () => {};
      insertNodes.mockClear();
      insertNodes.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          endTry = () =>
            end === "stored" ? resolve([storedAudio]) : reject(refusal());
        })
      );
      await press("Save");
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
      await fireEvent.click(view.getAllByRole("button")[0]);
      endTry();
      await waitFor(() =>
        expect(saves.mock.settledResults.at(-1)?.type).not.toBe("incomplete")
      );
      await get(confirmationNotification)?.confirmAction?.callback?.();
      await tick();

      expect(offered()).toBe(next);
      capture.discardEmbedRecording(first);
      expect(offered()).toBeUndefined();
    }
  );

  it("takes the message about it away when its block is deleted", async () => {
    await keepRecording();
    expect(await capture.save()).toBe(false);
    capture.update((store) => ({ ...store, body: { blocks: [text] } as never }));
    capture.onMdContentChanges(new CustomEvent("change", { detail: {} }));

    await waitFor(() => expect(shownErrors()).toEqual([]));
  });

  it("is removed again when it is discarded while its note is inserted", async () => {
    const mutate = vi.fn(async (_mutation: object) => ({ ok: true }));
    mocks.storedNodes = {
      query: async () => ({ data: [] }),
      signal: () => ({ get: () => [], subscribe: () => () => undefined }),
      mutate: mutate as never
    };
    const finishSave = vi.spyOn(appStore, "addToRecents");
    const save = holdInsert();
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
    await goBack(embed);
    save();
    await firstSaveEnd();
    mocks.storedNodes = undefined;

    expect(mutate).toHaveBeenCalledExactlyOnceWith({
      operation: "delete",
      id: insertNodes.mock.calls[0][0].id
    });
    expect(finishSave).not.toHaveBeenCalled();
    expect(embed.onUpdate).not.toHaveBeenCalled();
    expect(shownErrors()).toEqual([]);
    finishSave.mockRestore();
  });

  it.each(["stored", "given up"])(
    "takes the message about it away once its first save is %s",
    async (end) => {
      const save = holdInsert();
      const embed = showEmbed(first);
      await record(embed, new Blob(["fake recording"]));
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
      expect(await capture.save()).toBe(false);
      expect(shownErrors()).toEqual([noteRefusal]);

      if (end === "given up") await goBack(embed);
      else save();
      await waitFor(() => expect(shownErrors()).toEqual([]));
    }
  );

  it("still holds the note after its embed lost an earlier reference by turning into an image and back", async () => {
    const show = (body: object) =>
      capture.update((store) => ({
        ...store,
        body: { blocks: [{ ...embedBlock(first), body }] } as never
      }));
    show({ subType: NodeType.AUDIO, id: "node:gone" });
    await keepRecording();
    show({ subType: NodeType.IMAGE });
    show({ subType: NodeType.AUDIO });

    await showEmbed(first).view.findByText("Save");
    expect(await capture.save()).toBe(false);
    expect(shownErrors()).toEqual([noteRefusal]);
  });

  it("is still offered when the stored draft has an earlier reference in its embed", async () => {
    await keepRecording();
    const body = { subType: NodeType.AUDIO, id: "node:earlier" };
    loadStored([{ ...embedBlock(first), body }]);

    expect(await capture.save()).toBe(false);
    await showEmbed(first, body.id).view.findByText("Save");
  });

  it("does not come back with a stored draft once its embed was deleted", async () => {
    await keepRecording();
    capture.update((store) => ({
      ...store,
      body: { blocks: [text] } as never
    }));
    loadStored([text]);

    expect(blocksNow()).toEqual([text]);
    insertNodes.mockImplementation(async (nodes) => [nodes].flat());
    expect(await capture.save()).toBe(true);
  });

  it.each(["refused", "discarded"])(
    "is shown as being saved in a reopened embed until it is %s",
    async (end) => {
      const recording = new Blob(["fake recording"]);
      let refuse = () => {};
      insertNodes.mockReturnValueOnce(
        new Promise((_resolve, reject) => (refuse = () => reject(refusal())))
      );
      const embed = showEmbed(first);
      await record(embed, recording);
      await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
      embed.unmount();
      loadStored([text]);

      const again = showEmbed(first);
      await again.view.findByText("Saving...");
      await again.view.findByText(/0:03/);
      for (const label of ["Record", "Start", "Save"]) {
        expect(again.view.queryByText(label)).toBeNull();
      }
      expect(await capture.save()).toBe(false);
      if (end === "discarded") {
        await fireEvent.click(again.view.getByRole("button"));
        expect(again.view.queryByText("Saving...")).not.toBeNull();
        await get(confirmationNotification)?.confirmAction?.callback?.();
        await again.view.findByRole("button", { name: "Record" });
      }
      refuse();
      await firstSaveEnd();

      if (end === "refused") await again.view.findByText("Save");
      expect(capture.get().unsavedEmbedRecordings?.[first]?.data).toBe(
        end === "refused" ? recording : undefined
      );
    }
  );

  it.each([
    [
      "an image embed",
      { ...embedBlock(first), body: { subType: NodeType.IMAGE } }
    ],
    ["text", { ...text, id: first }]
  ])(
    "is offered in an embed of its own when the note is saved after its block became %s",
    async (_what, turned) => {
      const recording = new Blob(["fake recording"]);
      await keepRecording(recording);
      const blocks = [turned, embedBlock(second)];
      capture.update((store) => ({ ...store, body: { blocks } as never }));

      expect(await capture.save()).toBe(false);
      expect(shownErrors()).toEqual([noteRefusal]);
      const [kept, own, next] = blocksNow();
      expect([kept, next]).toEqual(blocks);
      expect(own).toEqual(embedBlock(own.id));
      expect(Object.keys(capture.get().unsavedEmbedRecordings!)).toEqual([
        own.id
      ]);

      insertNodes.mockImplementation(async (nodes) => [nodes].flat());
      const embed = showEmbed(own.id);
      await embed.press("Save");
      await waitFor(() => expect(embed.onUpdate).toHaveBeenCalledTimes(1));
      expect(upload.mock.calls.at(-1)?.[2]).toBe(recording);
      expect(await capture.save()).toBe(true);
    }
  );

  it("leaves the editor alone while another embed records", async () => {
    await keepRecording();
    const image = { ...embedBlock(first), body: { subType: NodeType.IMAGE } };
    const blocks = [image, embedBlock(second)];
    capture.update((store) => ({ ...store, body: { blocks } as never }));
    const release = capture.holdForEmbedRecorder(PlayActionState.RUNNING);
    expect(await capture.save()).toBe(false);
    expect(blocksNow()).toEqual(blocks);

    release();
    expect(await capture.save()).toBe(false);
    expect(blocksNow()).toHaveLength(3);
  });

  it("gives an embed turned into an image its own controls", async () => {
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await embed.view.findByText("Save");
    await embed.turnInto(NodeType.IMAGE);

    await embed.view.findByRole("button", { name: "Upload" });
    expect(embed.view.queryByText("Save")).toBeNull();
    await embed.turnInto(NodeType.AUDIO);
    await embed.view.findByText("Save");
  });

  it("does not fill an embed turned into an image during its save", async () => {
    let finish = () => {};
    insertNodes.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve([{ id: "node:fake" }])))
    );
    const embed = showEmbed(first);
    await record(embed, new Blob(["fake recording"]));
    await waitFor(() => expect(insertNodes).toHaveBeenCalledTimes(1));
    await embed.turnInto(NodeType.IMAGE);
    await embed.view.findByRole("button", { name: "Upload" });
    finish();
    await firstSaveEnd();
    await waitFor(() =>
      expect(capture.isSavingEmbedRecording(first)).toBe(false)
    );

    expect(embed.onUpdate).not.toHaveBeenCalled();
    expect(capture.get().unsavedEmbedRecordings).toEqual({});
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
