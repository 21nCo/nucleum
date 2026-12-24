import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within
} from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  insertNodes: vi.fn(),
  onDrop: undefined as
    undefined | ((all: File[], valid: File[], errors: unknown[]) => unknown)
}));

vi.hoisted(() => {
  Element.prototype.animate = (() => ({
    cancel: () => undefined,
    finished: Promise.resolve()
  })) as never;
});

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), openResource: vi.fn() }
}));
vi.mock("@nucleum/shared-state/files/file-upload", () => ({
  fileUpload: { uploadFileV2: vi.fn(async () => [{ id: "file:fake" }]) },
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
vi.mock("@21n/ui/actions/fileDrop.action", () => ({
  fileDrop: (_node: HTMLElement, options: { onDrop: typeof mocks.onDrop }) => {
    mocks.onDrop = options.onDrop;
    return { update: () => undefined, destroy: () => undefined };
  }
}));
vi.mock("./capture-persistence", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  insertCapturedNodes: mocks.insertNodes
}));

import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { NoteNotStoredError } from "./capture-persistence";
import { ActiveCaptureStore } from "./capture.store";

vi.stubGlobal(
  "matchMedia",
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }))
);

const { default: AudioCapture } = await import("./AudioCapture.svelte");
const { default: FileUploader } = await import("./FileUploader.svelte");

const recording = new Blob(["fake recording"], { type: "audio/webm" });
const shownErrors = () =>
  get(toasts)
    .filter((toast) => toast.type === AlertType.ERROR)
    .map((toast) => toast.message);

const controlLabelled = (label: HTMLElement) =>
  within(label.parentElement!).getByRole("button");

describe("Capture keeps what the store refused, so it can be saved again", () => {
  let captureStore: ActiveCaptureStore;

  beforeEach(() => {
    toasts.reset();
    mocks.insertNodes
      .mockReset()
      .mockRejectedValue(new NoteNotStoredError({ ok: false }));
    captureStore = new ActiveCaptureStore("capture:retry" as IRecordId);
  });

  afterEach(() => {
    cleanup();
    toasts.reset();
  });

  it("a finished recording", async () => {
    await expect(
      captureStore.saveAudioRecording(recording, 3)
    ).rejects.toBeInstanceOf(NoteNotStoredError);
    const save = vi.spyOn(captureStore, "saveAudioRecording");
    const { getByText, findByText } = render(AudioCapture, {
      captureStore
    });
    getByText(/0:03/);

    await fireEvent.click(controlLabelled(getByText("Save")));
    await waitFor(() =>
      expect(shownErrors()).toEqual([
        "Recording not saved. Keep this open and try again."
      ])
    );

    mocks.insertNodes.mockResolvedValue([{ id: "node:fake" }]);
    await fireEvent.click(controlLabelled(getByText("Save")));
    await findByText("Start");

    expect(save.mock.calls.map(([data]) => data)).toEqual([
      recording,
      recording
    ]);
    expect(captureStore.get().unsavedRecording).toBeUndefined();
  });

  it("a picked file", async () => {
    const { findByText, getByRole } = render(FileUploader, { captureStore });
    const file = new File(["fake"], "fake.pdf", { type: "application/pdf" });
    await mocks.onDrop?.([file], [file], []);

    await findByText("1 file selected");
    expect(shownErrors()).toEqual([
      "Note not saved. Keep this open and try again."
    ]);

    const save = vi.spyOn(captureStore, "saveFile");
    mocks.insertNodes.mockResolvedValue([{ id: "node:fake" }]);
    await fireEvent.click(getByRole("button", { name: "Save" }));
    await findByText("Drag and drop your files here");

    expect(save.mock.calls.map(([saved]) => saved)).toEqual([file]);
  });
});
