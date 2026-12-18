import { afterEach, describe, expect, it, vi } from "vitest";
import {
  finishEditMode,
  registerEditModeFinisher
} from "@nucleum/shared-state/resources/edit-mode-finish";
import { resolveTitleSaveQueue } from "@nucleum/features/records/title-save-queue";
import {
  registerCollectionTitleFinisher,
  resolveCollectionTitleDraft
} from "./collection-edit-finish";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let nextId = 0;

/** A draft over a fake collection whose saves settle when the test says. */
function setup(stored = "Stored") {
  const id = `collection:draft-${++nextId}`;
  const state = { label: stored, isInEditMode: true };
  const saves: {
    label: string;
    resolve: () => void;
    reject: (error: unknown) => void;
  }[] = [];
  const reportFailure = vi.fn();
  const draft = resolveCollectionTitleDraft(id, {
    readStoredLabel: () => state.label,
    isInEditMode: () => state.isInEditMode,
    modify: (label) => {
      const pending = deferred();
      saves.push({ label, ...pending });
      return pending.promise;
    },
    reportFailure
  });
  const queue = resolveTitleSaveQueue(id);
  return { id, state, saves, reportFailure, draft, queue };
}

describe("collection body title draft", () => {
  let releases: (() => void)[] = [];

  afterEach(() => {
    for (const release of releases) release();
    releases = [];
  });

  function finish(id: string, onClose = vi.fn()) {
    return { done: finishEditMode(id, onClose), onClose };
  }

  it("follows the stored title until edited", () => {
    const { draft } = setup();

    expect(draft.follow("Stored")).toBe("Stored");
    draft.edit("Typed");
    expect(draft.follow("Elsewhere")).toBe("Typed");
  });

  it("saves the edited title before edit mode closes", async () => {
    const { id, draft, saves } = setup();
    releases.push(registerCollectionTitleFinisher(id, draft));
    draft.edit(" Renamed ");

    const { done, onClose } = finish(id);
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    saves[0].resolve();
    await done;

    expect(saves[0].label).toBe("Renamed");
    expect(onClose).toHaveBeenCalledOnce();
    expect(draft.isEdited).toBe(false);
  });

  it("closes without saving an unedited title or outside edit mode", async () => {
    const first = setup();
    const second = setup();
    second.state.isInEditMode = false;
    second.draft.edit("Renamed");
    releases.push(
      registerCollectionTitleFinisher(first.id, first.draft),
      registerCollectionTitleFinisher(second.id, second.draft)
    );

    const a = finish(first.id);
    const b = finish(second.id);
    await Promise.all([a.done, b.done]);

    expect(first.saves).toHaveLength(0);
    expect(second.saves).toHaveLength(0);
    expect(a.onClose).toHaveBeenCalledOnce();
    expect(b.onClose).toHaveBeenCalledOnce();
  });

  it("keeps edit mode open and the draft when the save fails, reporting it once", async () => {
    const { id, draft, saves, reportFailure } = setup();
    releases.push(registerCollectionTitleFinisher(id, draft));
    draft.edit("Renamed");
    void draft.save();
    await vi.waitFor(() => expect(saves).toHaveLength(1));

    const { done, onClose } = finish(id);
    saves[0].reject(new Error("offline"));
    await done;

    expect(onClose).not.toHaveBeenCalled();
    expect(saves).toHaveLength(1);
    expect(reportFailure).toHaveBeenCalledOnce();
    expect(draft.follow("Stored")).toBe("Renamed");
  });

  it("saves text typed while the exit save runs before closing", async () => {
    const { id, draft, saves } = setup();
    releases.push(registerCollectionTitleFinisher(id, draft));
    draft.edit("Renamed");

    const { done, onClose } = finish(id);
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    draft.edit("Renamed again");
    saves[0].resolve();
    await vi.waitFor(() => expect(saves).toHaveLength(2));
    saves[1].resolve();
    await done;

    expect(saves.map((save) => save.label)).toEqual([
      "Renamed",
      "Renamed again"
    ]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("reads the draft only after another editor's queued save settles", async () => {
    const { id, draft, saves, queue } = setup();
    releases.push(registerCollectionTitleFinisher(id, draft));
    const topBar = deferred();
    queue.submit("Top bar", () => topBar.promise);

    const { done, onClose } = finish(id);
    draft.edit("Typed during the top bar save");
    topBar.resolve();
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    saves[0].resolve();
    await done;

    expect(saves[0].label).toBe("Typed during the top bar save");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("gives way to a title submitted from another editor after the last edit", async () => {
    const { id, draft, saves, queue } = setup();
    releases.push(registerCollectionTitleFinisher(id, draft));
    draft.edit("Body");
    const failed = draft.save();
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    saves[0].reject(new Error("offline"));
    await failed;
    await queue.submit("Top bar", async () => {}).save;

    expect(draft.follow("Top bar")).toBe("Top bar");
    const { done, onClose } = finish(id);
    await done;

    expect(saves).toHaveLength(1);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps the draft for an editor shown again", () => {
    const { id, draft } = setup();
    draft.edit("Typed before the editor was removed");

    const again = resolveCollectionTitleDraft(id, {
      readStoredLabel: () => "Stored",
      isInEditMode: () => true,
      modify: async () => {},
      reportFailure: () => {}
    });

    expect(again).toBe(draft);
    expect(again.follow("Stored")).toBe("Typed before the editor was removed");
  });

  it("saves a draft still edited when edit mode ends, then starts unedited", async () => {
    const { draft, saves } = setup();
    draft.edit("Typed late");

    draft.endEditing();

    await vi.waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0].label).toBe("Typed late");
    expect(draft.isEdited).toBe(false);
  });

  it("runs before finishers registered earlier, such as the top bar title's", async () => {
    const { id, draft, saves } = setup();
    const steps: string[] = [];
    releases.push(
      registerEditModeFinisher(id, async () => {
        steps.push("top bar title");
        return true;
      }),
      registerCollectionTitleFinisher(id, draft)
    );
    draft.edit("Body");

    const { done } = finish(id, vi.fn(() => steps.push("close")));
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    steps.push("body title");
    saves[0].resolve();
    await done;

    expect(steps).toEqual(["body title", "top bar title", "close"]);
  });
});
