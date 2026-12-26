import { beforeEach, describe, expect, it, vi } from "vitest";

const { mutate, query } = vi.hoisted(() => ({
  mutate: vi.fn(),
  query: vi.fn()
}));

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { table: () => ({ mutate, query }) }
}));
vi.mock("@nucleum/client/runtime/account/session-token", () => ({
  resolveCurrentUserId: () => Promise.resolve("user:fake-owner")
}));

import { ResourceActions } from "@nucleum/features/records/resource.actions";
import { ActiveResourceStore } from "@nucleum/shared-state/resources/active-resource.store";

type Action = "archive" | "trash";

const activeState = { isArchived: false, trashedAt: null, trashedBy: null };
const archivedState = { ...activeState, isArchived: true };
const storedArchiveTime = 1_700_000_000_000;
const trashedState = {
  ...activeState,
  trashedAt: new Date(0),
  trashedBy: "user:fake-owner"
};

const directions = [
  {
    operation: "archive",
    action: "archive" as Action,
    from: activeState,
    to: { ...archivedState, updatedAt: storedArchiveTime }
  },
  {
    operation: "unarchive",
    action: "archive" as Action,
    from: archivedState,
    to: activeState
  },
  {
    operation: "trash",
    action: "trash" as Action,
    from: activeState,
    to: { ...trashedState, trashedAt: expect.any(Date) }
  },
  {
    operation: "restore",
    action: "trash" as Action,
    from: trashedState,
    to: activeState
  }
];

const cases = ["node", "objective", "collection"].flatMap((resource) =>
  directions.map((direction) => ({ resource, ...direction }))
);

function openRecord(id: string, state: (typeof directions)[number]["from"]) {
  const record = { id, createdAt: 0, updatedAt: 0, label: "Fake", ...state };
  const store = ActiveResourceStore.resolve(id);
  store.set({ ...record });
  return { record, store };
}

describe("lifecycle actions on an open record", () => {
  beforeEach(() => {
    mutate.mockReset().mockResolvedValue({ ok: true });
    query
      .mockReset()
      .mockResolvedValue({ data: [{ updatedAt: storedArchiveTime }] });
  });

  it.each(cases)(
    "$operation of an open $resource changes the open record at once",
    async ({ resource, operation, action, from, to }) => {
      const { record, store } = openRecord(`${resource}:${operation}`, from);

      await new ResourceActions(record)[action]().callback?.();

      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({ operation, id: record.id })
      );
      expect(store.get()).toEqual({ ...record, ...to });
    }
  );

  it.each(cases)(
    "a failed $operation leaves the open $resource as it was",
    async ({ resource, operation, action, from }) => {
      const { record, store } = openRecord(
        `${resource}:failed-${operation}`,
        from
      );
      const onChange = vi.fn();
      const actions = new ResourceActions(record, {
        lifecycle: {
          onArchive: onChange,
          onUnarchive: onChange,
          onTrash: onChange,
          onRestore: onChange
        }
      });

      mutate.mockRejectedValueOnce(new Error("Fake write failure"));
      await expect(actions[action]().callback?.()).rejects.toThrow(
        "Fake write failure"
      );
      mutate.mockResolvedValueOnce({ ok: false });
      await expect(actions[action]().callback?.()).rejects.toThrow(
        "DataFn mutation failed"
      );

      expect(store.get()).toEqual(record);
      expect(onChange).not.toHaveBeenCalled();
    }
  );

  it("shows the current time as the archive date when the stored one cannot be read", async () => {
    const { record, store } = openRecord("node:unread", activeState);
    query.mockRejectedValueOnce(new Error("Fake read failure"));

    const startedAt = Date.now();
    await new ResourceActions(record).archive().callback?.();

    expect(store.get()).toMatchObject({ isArchived: true });
    expect(new Date(store.get().updatedAt).getTime()).toBeGreaterThanOrEqual(
      startedAt
    );
  });

  it("leaves other open records alone when the changed one is not open", async () => {
    const { record, store } = openRecord("node:open", activeState);

    await new ResourceActions({ ...record, id: "node:not-open" })
      .archive()
      .callback?.();

    expect(store.get()).toEqual(record);
  });
});
