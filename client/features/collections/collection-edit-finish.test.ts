import { afterEach, describe, expect, it, vi } from "vitest";
import {
  finishEditMode,
  registerEditModeFinisher
} from "@nucleum/shared-state/resources/edit-mode-finish";
import {
  resolveTitleSaveQueue,
  type TitleSaveQueue
} from "@nucleum/features/records/title-save-queue";
import {
  registerCollectionTitleFinisher,
  submitCollectionTitle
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
function freshQueue(): { id: string; queue: TitleSaveQueue } {
  const id = `collection:test-${++nextId}`;
  return { id, queue: resolveTitleSaveQueue(id) };
}

describe("submitCollectionTitle", () => {
  it("saves a new title and skips an empty one", async () => {
    const { queue } = freshQueue();
    const save = vi.fn(async () => {});

    await submitCollectionTitle(queue, "", "Stored", save);
    await submitCollectionTitle(queue, "Renamed", "Stored", save);

    expect(save).toHaveBeenCalledExactlyOnceWith("Renamed");
  });

  it("does not save the stored title again", async () => {
    const { queue } = freshQueue();
    const save = vi.fn(async () => {});

    await submitCollectionTitle(queue, "Stored", "Stored", save);

    expect(save).not.toHaveBeenCalled();
  });

  it("returns the queued save of the same title, including its failure", async () => {
    const { queue } = freshQueue();
    const pending = deferred();
    const save = vi.fn(() => pending.promise);

    const first = submitCollectionTitle(queue, "Renamed", "Stored", save);
    const second = submitCollectionTitle(queue, "Renamed", "Stored", save);
    pending.reject(new Error("offline"));

    await expect(first).rejects.toThrow("offline");
    await expect(second).rejects.toThrow("offline");
    expect(save).toHaveBeenCalledOnce();
  });
});

describe("collection body title finisher", () => {
  let releases: (() => void)[] = [];

  afterEach(() => {
    for (const release of releases) release();
    releases = [];
  });

  function register(
    id: string,
    editor: Partial<Parameters<typeof registerCollectionTitleFinisher>[1]>
  ) {
    releases.push(
      registerCollectionTitleFinisher(id, {
        isInEditMode: () => true,
        readEditedDraft: () => undefined,
        settlePendingSaves: () => undefined,
        submit: async () => {},
        ...editor
      })
    );
  }

  it("saves the edited title before edit mode closes", async () => {
    const steps: string[] = [];
    register("collection:1", {
      readEditedDraft: () => " Renamed ",
      submit: async (label) => void steps.push(`save ${label}`)
    });

    await finishEditMode("collection:1", () => steps.push("close"));

    expect(steps).toEqual(["save Renamed", "close"]);
  });

  it("closes without saving an unedited title or outside edit mode", async () => {
    const submit = vi.fn(async () => {});
    register("collection:1", { submit });
    register("collection:2", {
      isInEditMode: () => false,
      readEditedDraft: () => "Renamed",
      submit
    });
    const close = vi.fn();

    await finishEditMode("collection:1", close);
    await finishEditMode("collection:2", close);

    expect(submit).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("keeps edit mode open when the save fails", async () => {
    register("collection:1", {
      readEditedDraft: () => "Renamed",
      submit: async () => {
        throw new Error("offline");
      }
    });
    const close = vi.fn();

    await finishEditMode("collection:1", close);

    expect(close).not.toHaveBeenCalled();
  });

  it("reads the draft only after queued title saves settle", async () => {
    let draft: string | undefined;
    const pending = deferred();
    const saved: string[] = [];
    register("collection:1", {
      readEditedDraft: () => draft,
      settlePendingSaves: () => pending.promise,
      submit: async (label) => void saved.push(label)
    });
    const close = vi.fn();

    const finishing = finishEditMode("collection:1", close);
    draft = "Typed while the top bar saved";
    pending.resolve();
    await finishing;

    expect(saved).toEqual(["Typed while the top bar saved"]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("saves text typed while the exit save runs before closing", async () => {
    let draft = "Renamed";
    const first = deferred();
    const saved: string[] = [];
    register("collection:1", {
      readEditedDraft: () => draft,
      submit: (label) => {
        saved.push(label);
        return saved.length === 1 ? first.promise : Promise.resolve();
      }
    });
    const close = vi.fn();

    const finishing = finishEditMode("collection:1", close);
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    draft = "Renamed again";
    first.resolve();
    await finishing;

    expect(saved).toEqual(["Renamed", "Renamed again"]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps the typed draft when the exit save fails after more typing", async () => {
    let draft = "Renamed";
    const first = deferred();
    register("collection:1", {
      readEditedDraft: () => draft,
      submit: () => first.promise
    });
    const close = vi.fn();

    const finishing = finishEditMode("collection:1", close);
    await Promise.resolve();
    draft = "Renamed again";
    first.reject(new Error("offline"));
    await finishing;

    expect(close).not.toHaveBeenCalled();
    expect(draft).toBe("Renamed again");
  });

  it("runs alongside the top bar title's editor", async () => {
    const steps: string[] = [];
    register("collection:1", {
      readEditedDraft: () => "Body",
      submit: async () => void steps.push("body title")
    });
    releases.push(
      registerEditModeFinisher("collection:1", async () => {
        steps.push("top bar title");
        return true;
      })
    );

    await finishEditMode("collection:1", () => steps.push("close"));

    expect(steps).toEqual(["body title", "top bar title", "close"]);
  });
});
