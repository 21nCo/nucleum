import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captureMutate: vi.fn(),
  nodeMutate: vi.fn(),
  openResource: vi.fn(),
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    log: vi.fn(),
    warn: vi.fn()
  }
}));

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: mocks.logger
}));
vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), openResource: mocks.openResource }
}));
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: vi.fn(() => true), setState: vi.fn() }
}));
vi.mock("@nucleum/shared-state/files/file-upload", () => ({
  fileUpload: { uploadFileV2: vi.fn(async () => [{ id: "file:fake" }]) }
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
vi.mock("@nucleum/features/memory/capture/capture-location", () => ({
  resolveLocation: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    capture: { mutate: mocks.captureMutate },
    node: { mutate: mocks.nodeMutate },
    table: () => ({ mutate: mocks.nodeMutate })
  }
}));

import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { NoteNotStoredError } from "./capture-persistence";
import { ActiveCaptureStore } from "./capture.store";

const failure = new Error("fake write failure");
const refused = {
  ok: false,
  errors: [{ code: "INTERNAL", message: "fake refusal", path: "$" }]
};
const noteError = "Note not saved. Keep this open and try again.";
const body = {
  blocks: [
    {
      id: "node:block",
      contentType: NodeType.SIMPLE_TEXT,
      body: "Fake note text"
    }
  ]
};

const shownErrors = () =>
  get(toasts)
    .filter((toast) => toast.type === AlertType.ERROR)
    .map((toast) => toast.message);
const settle = () => new Promise((resolve) => setImmediate(resolve));
const draftDeletes = () =>
  mocks.captureMutate.mock.calls.filter(
    ([mutation]) => mutation.operation === "delete"
  );
const textFile = (type: string, name: string) =>
  Object.assign(new File(["Fake file text"], name, { type }), {
    text: async () => "Fake file text"
  });

const outcomes: [string, () => void, unknown][] = [
  ["refuses", () => mocks.nodeMutate.mockResolvedValue(refused), refused],
  [
    "partly refuses",
    () => mocks.nodeMutate.mockResolvedValue([{ ok: true }, refused]),
    [{ ok: true }, refused]
  ],
  ["rejects", () => mocks.nodeMutate.mockRejectedValue(failure), failure]
];

describe("Capture when the store does not take the note", () => {
  let capture: ActiveCaptureStore;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.captureMutate.mockReset().mockResolvedValue({ ok: true });
    mocks.nodeMutate.mockReset().mockResolvedValue({ ok: true });
    toasts.reset();
    capture = new ActiveCaptureStore("capture:note-refused" as IRecordId);
    capture.update((store) => ({
      ...store,
      label: "Fake title",
      body: structuredClone(body) as never,
      isEmpty: false
    }));
  });

  afterEach(() => toasts.reset());

  describe.each(outcomes)("because it %s the write", (_name, fail, cause) => {
    beforeEach(() => fail());

    it("keeps the text and the draft and shows one error", async () => {
      expect(await capture.save()).toBe(false);
      await settle();

      expect(shownErrors()).toEqual([noteError]);
      expect(draftDeletes()).toEqual([]);
      expect(mocks.openResource).not.toHaveBeenCalled();
      expect(capture.get()).toMatchObject({
        label: "Fake title",
        body,
        isSaving: false,
        isEmpty: false
      });
      expect(mocks.captureMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "merge",
          record: expect.objectContaining({ body })
        })
      );
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ cause })
      );
    });

    it.each([
      [
        "a file",
        () =>
          capture.saveFile(
            textFile("application/pdf", "fake.pdf"),
            NodeType.PDF
          )
      ],
      [
        "a Markdown file",
        () =>
          capture.saveFile(
            textFile("text/markdown", "fake.md"),
            NodeType.NODULAR_MARKDOWN
          )
      ],
      [
        "several files",
        () =>
          capture.saveMultipleFiles([
            {
              file: textFile("application/pdf", "fake.pdf"),
              contentType: NodeType.PDF
            }
          ])
      ],
      [
        "several Markdown files",
        () =>
          capture.saveMultipleFiles([
            {
              file: textFile("text/markdown", "fake.md"),
              contentType: NodeType.NODULAR_MARKDOWN
            }
          ])
      ],
      ["a recording", () => capture.saveAudioRecording(new Blob(["fake"]), 1)],
      ["a photo", () => capture.saveCameraCapture(new Blob(["fake"]))],
      ["a page", () => capture.saveWebpage("https://example.com/fake-page")]
    ])("rejects a save of %s and keeps the draft", async (_kind, run) => {
      await expect(run()).rejects.toBeInstanceOf(NoteNotStoredError);
      await settle();

      expect(draftDeletes()).toEqual([]);
      expect(mocks.openResource).not.toHaveBeenCalled();
      expect(capture.get().isSaving).toBeFalsy();
    });
  });

  it("shows the error for a picked file and tells the caller", async () => {
    mocks.nodeMutate.mockResolvedValue(refused);
    const event = {
      target: { files: [textFile("application/pdf", "fake.pdf")] }
    } as unknown as Event;

    expect(await capture.handleCapture(event)).toBe(false);

    expect(shownErrors()).toEqual(["File not saved. Please add it again."]);
    expect(capture.get().isSaving).toBe(false);
  });

  it("saves the same note and clears the draft when the user tries again", async () => {
    mocks.nodeMutate.mockResolvedValueOnce(refused);
    await capture.save();
    toasts.reset();

    expect(await capture.save()).toBe(true);
    await settle();

    const [first, second] = mocks.nodeMutate.mock.calls.map(
      ([mutations]) => mutations[0].id
    );
    expect(second).toBe(first);
    expect(mocks.openResource).toHaveBeenCalledTimes(1);
    expect(draftDeletes()).toHaveLength(1);
    expect(shownErrors()).toEqual([]);
  });
});
