import { get } from "svelte/store";
import { vi } from "vitest";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";

const mocks = vi.hoisted(() => ({
  insertNodes: vi.fn(),
  upload: vi.fn()
}));

vi.mock("@nucleum/shared-state/files/file-upload", () => ({
  fileUpload: { uploadFileV2: mocks.upload },
  isUploadFailureShown: vi.fn(() => false)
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

vi.stubGlobal(
  "matchMedia",
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }))
);

/** The write of a captured node. A test refuses it with `NoteNotStoredError`. */
export const insertNodes = mocks.insertNodes;

/** The upload of a captured file. */
export const upload = mocks.upload;

/** The messages of the error toasts on screen. */
export const shownErrors = () =>
  get(toasts)
    .filter((toast) => toast.type === AlertType.ERROR)
    .map((toast) => toast.message);
