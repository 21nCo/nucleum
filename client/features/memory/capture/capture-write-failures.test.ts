import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  captureMutate: vi.fn(),
  nodeMutate: vi.fn(async () => ({ ok: true })),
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
vi.mock("@nucleum/features/memory/capture/capture-location", () => ({
  resolveLocation: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    capture: { mutate: mocks.captureMutate },
    node: { mutate: mocks.nodeMutate },
    collection: {
      query: vi.fn(async () => ({ data: [{ id: "collection:typed" }] }))
    },
    table: () => ({ mutate: mocks.nodeMutate })
  }
}));

import { LinkType } from "@nucleum/datafn/link.type";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import type { INodeThumb } from "@nucleum/features/memory/node/node.type";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { ActiveCaptureStore } from "./capture.store";
import type { ICaptureLink } from "./capture.type";

const failure = new Error("fake write failure");
const refused = {
  ok: false,
  errors: [{ code: "INTERNAL", message: "fake refusal", path: "$" }]
};
const linked = {
  id: "node:linked",
  contentType: NodeType.NODULAR_MARKDOWN
} as INodeThumb;
const directLink: ICaptureLink = {
  from: "root",
  to: linked.id,
  linkType: LinkType.DIRECT,
  toType: Resource.node,
  toSubType: NodeType.NODULAR_MARKDOWN
};
const contentError = "Draft not saved. Keep this open and try again.";
const linksError = "Links on this draft were not saved.";
const cleanUpError = "Note saved, but its draft is still in your drafts.";

const shownErrors = () =>
  get(toasts)
    .filter((toast) => toast.type === AlertType.ERROR)
    .map((toast) => toast.message);

const settle = () => new Promise((resolve) => setImmediate(resolve));

function failOn(operation: "merge" | "delete") {
  mocks.captureMutate.mockImplementation(
    async (mutation: { operation: string }) => {
      if (mutation.operation === operation) throw failure;
      return { ok: true };
    }
  );
}

function holdNextWrite() {
  let reject: (error: Error) => void = () => undefined;
  mocks.captureMutate.mockReturnValueOnce(
    new Promise((_resolve, rejectWrite) => {
      reject = rejectWrite;
    })
  );
  return (error: Error) => reject(error);
}

describe("Capture write failures", () => {
  const unhandled = vi.fn();
  let capture: ActiveCaptureStore;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.captureMutate.mockReset().mockResolvedValue({ ok: true });
    toasts.reset();
    capture = new ActiveCaptureStore("capture:write-failures" as IRecordId);
    process.on("unhandledRejection", unhandled);
  });

  afterEach(async () => {
    await settle();
    process.off("unhandledRejection", unhandled);
    toasts.reset();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it.each([
    ["rejects", () => mocks.captureMutate.mockRejectedValue(failure), failure],
    [
      "is refused",
      () => mocks.captureMutate.mockResolvedValue(refused),
      expect.objectContaining({ cause: refused })
    ]
  ])(
    "shows one error until a save succeeds when a content save %s",
    async (_name, fail, error) => {
      fail();
      await capture.persistContent();
      expect(shownErrors()).toEqual([contentError]);
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ error })
      );

      toasts.reset();
      await capture.persistContent();
      expect(shownErrors()).toEqual([]);
      expect(mocks.logger.error).toHaveBeenCalledTimes(2);

      mocks.captureMutate.mockResolvedValue({ ok: true });
      await capture.persistContent();
      fail();
      await capture.persistContent();
      expect(shownErrors()).toEqual([contentError]);

      mocks.captureMutate.mockResolvedValue({ ok: true });
      await capture.persistContent();
      fail();
      await capture.persistContent();
      expect(shownErrors()).toEqual([contentError, contentError]);
    }
  );

  it.each([
    {
      name: "a mention is added",
      run: () => capture.addMentionLink("root" as IRecordId, linked),
      links: [linked.id]
    },
    {
      name: "a link is added",
      run: () => capture.directLink(linked),
      links: [linked.id]
    },
    {
      name: "a type is selected",
      run: () => capture.onTypeSelect("collection:typed" as IRecordId),
      links: ["collection:typed"]
    },
    {
      name: "a mention is removed",
      before: [directLink],
      run: () => capture.removeMentionLink("root" as IRecordId, linked.id),
      links: []
    },
    {
      name: "a link is removed",
      before: [directLink],
      run: () => capture.removeDLink(linked.id),
      links: []
    }
  ])(
    "shows one error when the links are not saved after $name",
    async ({ before = [], run, links }) => {
      capture.update((store) => ({ ...store, links: before }));
      failOn("merge");

      await run();
      await settle();

      expect(shownErrors()).toEqual([linksError]);
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ error: failure })
      );
      expect(capture.get().links?.map((link) => link.to)).toEqual(links);
    }
  );

  it("shows one error when several links of one paste are not saved", async () => {
    failOn("merge");

    await Promise.all(
      ["node:first", "node:second"].map((id) =>
        capture.addMentionLink(
          "root" as IRecordId,
          { ...linked, id } as INodeThumb
        )
      )
    );

    expect(shownErrors()).toEqual([linksError]);
    expect(mocks.logger.error).toHaveBeenCalledTimes(2);
  });

  it("keeps later changes when an earlier link removal is not saved", async () => {
    capture.update((store) => ({ ...store, links: [directLink] }));
    const rejectRemoval = holdNextWrite();
    capture.removeMentionLink("root" as IRecordId, linked.id);
    await capture.directLink({ ...linked, id: "node:newer" } as INodeThumb);
    capture.update((store) => ({ ...store, label: "Newer title" }));

    rejectRemoval(failure);
    await settle();

    expect(capture.get().links?.map((link) => link.to)).toEqual(["node:newer"]);
    expect(capture.get().label).toBe("Newer title");
    expect(shownErrors()).toEqual([linksError]);
  });

  describe.each([
    ["saved", () => capture.saveMarkdownCapture()],
    [
      "saved and reset",
      async () => {
        await capture.saveMarkdownCapture();
        await settle();
        capture.reset();
      }
    ],
    ["reset", async () => capture.reset()]
  ])("a write that fails after the draft was %s", (_when, endDraft) => {
    it.each([
      ["content", () => capture.persistContent()],
      ["link", () => capture.directLink(linked)],
      [
        "link removal",
        async () => {
          capture.update((store) => ({ ...store, links: [directLink] }));
          capture.removeMentionLink("root" as IRecordId, linked.id);
        }
      ]
    ])("is only logged for a %s save", async (_name, write) => {
      const rejectWrite = holdNextWrite();
      const written = write();
      await settle();
      await endDraft();
      await settle();
      const { isAvoidSaveLeaks } = capture.get();

      rejectWrite(failure);
      await written;
      await settle();

      expect(shownErrors()).toEqual([]);
      expect(capture.get().isAvoidSaveLeaks).toBe(isAvoidSaveLeaks);
      expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ error: failure })
      );
    });
  });

  it("still shows the first error of a new draft after a late failure of the old one", async () => {
    const rejectWrite = holdNextWrite();
    const written = capture.persistContent();
    capture.reset();
    rejectWrite(failure);
    await written;

    mocks.captureMutate.mockRejectedValue(failure);
    await capture.persistContent();

    expect(shownErrors()).toEqual([contentError]);
  });

  it("shows the first failed save again after a stored draft is reopened", async () => {
    mocks.captureMutate.mockRejectedValue(failure);
    await capture.persistContent();
    toasts.reset();

    capture.load(capture.get());
    await capture.persistContent();
    await capture.persistContent();

    expect(shownErrors()).toEqual([contentError]);
  });

  it("only logs a content save scheduled before the draft was reset", async () => {
    vi.useFakeTimers();
    try {
      mocks.captureMutate.mockRejectedValue(failure);
      capture.onMdContentChanges(new CustomEvent("change"));
      capture.reset();
      await vi.advanceTimersByTimeAsync(1000);
    } finally {
      vi.useRealTimers();
    }

    expect(mocks.captureMutate).toHaveBeenCalledTimes(1);
    expect(shownErrors()).toEqual([]);
    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ error: failure })
    );
  });

  it("logs the reported errors when clearing the draft is refused", async () => {
    mocks.captureMutate.mockResolvedValue(refused);

    await capture.saveMarkdownCapture();
    await settle();

    expect(shownErrors()).toEqual([cleanUpError]);
    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cause: refused })
    );
  });

  it("returns and opens the saved note when its draft is not cleared", async () => {
    failOn("delete");

    const result = await capture.saveMarkdownCapture();
    await settle();

    const { nodeId } = capture.get();
    expect(result[0].id).toBe(nodeId);
    expect(mocks.openResource).toHaveBeenCalledExactlyOnceWith(
      nodeId,
      AccessMode.PAGE,
      expect.anything()
    );
    expect(shownErrors()).toEqual([cleanUpError]);
    expect(mocks.logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ error: failure })
    );
  });

  it("returns the saved page when its draft is not cleared", async () => {
    failOn("delete");

    const node = await capture.saveWebpage("https://example.com/fake-page");
    await settle();

    expect(mocks.openResource).toHaveBeenCalledExactlyOnceWith(
      node?.id,
      AccessMode.PAGE,
      expect.anything()
    );
    expect(shownErrors()).toEqual([cleanUpError]);
  });
});
