import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ captureMutate: vi.fn() }));

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), openResource: vi.fn() }
}));
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: vi.fn(() => true) }
}));
vi.mock("@nucleum/features/memory/capture/capture-location", () => ({
  resolveLocation: vi.fn(async () => undefined)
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
import { ActiveCaptureStore } from "./capture.store";
import type { ICapture } from "./capture.type";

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

describe("a draft after its note was saved", () => {
  beforeEach(() => {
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

    const reopen = (text: string) => {
      const reopened = ActiveCaptureStore.resolve(draftId);
      reopened.load({ id: draftId, body: bodyOf(text) } as ICapture);
      return reopened;
    };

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
