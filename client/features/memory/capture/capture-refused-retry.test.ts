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
  upload: vi.fn(),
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

import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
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
    mocks.upload.mockReset().mockResolvedValue([{ id: "file:fake" }]);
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

  it("files, also when the view was removed during the save", async () => {
    const files = ["one.pdf", "two.pdf"].map(
      (name) => new File(["fake"], name, { type: "application/pdf" })
    );
    for (const picked of [[files[0]], files]) {
      const { getByRole, findByText, unmount } = render(FileUploader, {
        captureStore
      });
      const dropped = mocks.onDrop?.(picked, picked, []);
      if (picked.length > 1) {
        await findByText("2 files selected");
        await fireEvent.click(getByRole("button", { name: "Save all" }));
      }
      unmount();
      await dropped;
      await waitFor(() => expect(shownErrors()).toHaveLength(1));
      toasts.reset();

      const again = render(FileUploader, { captureStore });
      again.getByText(
        picked.length > 1 ? "2 files selected" : "1 file selected"
      );
      again.unmount();
    }
  });

  it("a picked file, also when the next upload fails", async () => {
    const { findByText, getByRole, getByText } = render(FileUploader, {
      captureStore
    });
    const file = new File(["fake"], "fake.pdf", { type: "application/pdf" });
    await mocks.onDrop?.([file], [file], []);
    await findByText("1 file selected");

    mocks.upload.mockRejectedValue(new Error("fake upload failure"));
    await fireEvent.click(getByRole("button", { name: "Save" }));
    await findByText("Something went wrong");

    getByText("1 file selected");
  });

  it("the last picked file instead of several picked before it", async () => {
    const { findByText, queryByText } = render(FileUploader, { captureStore });
    const files = ["one.pdf", "two.pdf", "three.pdf"].map(
      (name) => new File(["fake"], name, { type: "application/pdf" })
    );
    await mocks.onDrop?.(files.slice(0, 2), files.slice(0, 2), []);
    await findByText("2 files selected");
    await mocks.onDrop?.([files[2]], [files[2]], []);

    await findByText("1 file selected");
    expect(queryByText("2 files selected")).toBeNull();
    expect(captureStore.get().selectedFiles?.files[0].file).toBe(files[2]);
  });

  it("a Markdown file that cannot be read on the next try", async () => {
    const { findByText, getByRole, getByText } = render(FileUploader, {
      captureStore
    });
    const file = Object.assign(
      new File(["fake"], "fake.md", { type: "text/markdown" }),
      {
        text: vi.fn(async () => "Fake text")
      }
    );
    await mocks.onDrop?.([file], [file], []);
    await findByText("1 file selected");

    file.text.mockRejectedValue(new Error("fake read failure"));
    await fireEvent.click(getByRole("button", { name: "Save" }));
    await findByText("Something went wrong");

    getByText("1 file selected");
  });

  it("a file refused while an earlier choice is still being saved", async () => {
    const { findByText, getByRole } = render(FileUploader, { captureStore });
    const files = ["one.pdf", "two.pdf", "three.pdf"].map(
      (name) => new File(["fake"], name, { type: "application/pdf" })
    );
    await mocks.onDrop?.(files.slice(0, 2), files.slice(0, 2), []);
    await findByText("2 files selected");
    let finish = () => {};
    const saveAll = vi
      .spyOn(captureStore, "saveMultipleFiles")
      .mockReturnValue(new Promise((resolve) => (finish = () => resolve([]))));
    await fireEvent.click(getByRole("button", { name: "Save all" }));
    await waitFor(() => expect(saveAll).toHaveBeenCalled());

    await mocks.onDrop?.([files[2]], [files[2]], []);
    finish();
    await new Promise((resolve) => setTimeout(resolve));

    expect(captureStore.get().selectedFiles?.files[0].file).toBe(files[2]);
  });

  it("a recording in a note once, however often Save is clicked", async () => {
    await expect(
      captureStore.saveAudioRecording(recording, 3)
    ).rejects.toBeInstanceOf(NoteNotStoredError);
    const standalone = render(AudioCapture, { captureStore });
    const embed = render(AudioCapture, {
      captureStore,
      accessPoint: ResourceAccessPoint.MARKDOWN_EMBED
    });
    expect(within(embed.container).queryByText("Save")).toBeNull();
    embed.unmount();

    const save = vi.spyOn(captureStore, "saveAudioRecording");
    let finish = (_nodes: unknown) => {};
    mocks.insertNodes.mockReturnValue(
      new Promise((resolve) => (finish = resolve))
    );
    captureStore.update((prev) => ({ ...prev, isSaving: false }));
    const button = controlLabelled(standalone.getByText("Save"));
    await fireEvent.click(button);
    await fireEvent.click(button);
    finish([{ id: "node:fake" }]);
    await standalone.findByText("Start");

    expect(save).toHaveBeenCalledTimes(1);
  });
});
