import "fake-indexeddb/auto";
import { render } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { datafn } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import type { IActiveObjectiveStore } from "@nucleum/features/focus/goals/goal.store";
import { ObjectiveStatus, ObjectiveType, type IObjective, type IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
import { updateObjectiveParent } from "@nucleum/features/focus/goals/goal.utils";
import SubGoalsPanel from "@nucleum/features/focus/goals/sub/SubGoalsPanel.svelte";
import { canSaveFocus } from "@nucleum/features/focus/preferences.store";
import { connectDatafnRemote, recordWrites } from "../../../../tests/fixtures/datafn-remote";

const OLD_PARENT = "objective:test-old-parent";
const NEW_PARENT = "objective:test-new-parent";
const SIBLING = "objective:test-sibling";
const MOVED = "objective:test-moved";
const SOURCE_READ = `read all under ${MOVED}`;
const LABEL = "Test sub-objective";

const cleanups: Array<() => void | Promise<unknown>> = [];

const addFromNestedList = vi.hoisted(() =>
  vi.fn<(payload: { id: string; label: string }) => Promise<void>>()
);

vi.mock("@21n/ui/compositions/nestedList/NestedList.svelte", () => ({
  default: (_: unknown, props: { onAddSub: typeof addFromNestedList }) => {
    addFromNestedList.mockImplementation(props.onAddSub);
  }
}));

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  addFromNestedList.mockReset();
});

const thumb = (id: string): IObjectiveThumb => ({
  id,
  type: ObjectiveType.INDEFINITE,
  status: ObjectiveStatus.NOT_STARTED,
  createdAt: new Date(0),
  updatedAt: new Date(0)
});

/** Names what a request does, such as `read objective:a` or `relate objective:b`. */
async function describeRequest(request: Request): Promise<string[]> {
  const body = await request.clone().json();
  if (request.url.endsWith("/query")) {
    const read = body.select?.includes("children.**") ? "read all under" : "read";
    return [`${read} ${body.filters?.id?.eq ?? body.filters?.id}`];
  }
  if (!request.url.endsWith("/mutation")) return [];
  return [body].flat().map(({ operation, id }) => `${operation} ${id}`);
}

/**
 * Connects the starting account with two parents, one of them holding the
 * objective to move. `holdAt` then pauses the named request until `release`.
 * The source read asks for all descendants, which this server does not serve,
 * so it gets a fixed answer.
 */
async function connectStartingAccount(name: string) {
  const saves = recordWrites();
  const requested = vi.fn();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let heldRequest: string | undefined;
  cleanups.push(release);
  cleanups.push(await connectDatafnRemote(`user:test-objective-${name}`, async (request) => {
    await saves.observe(request);
    const steps = await describeRequest(request);
    if (heldRequest && steps.includes(heldRequest)) {
      requested();
      await released;
    }
    if (steps[0]?.startsWith("read all under")) {
      const data = steps.includes(SOURCE_READ) ? [{ id: MOVED, parentId: OLD_PARENT, children: [] }] : [];
      return Response.json({ ok: true, result: { data, nextCursor: null } });
    }
  }));
  const objective = (id: string, parentId = "") => ({
    operation: "insert",
    id,
    record: {
      id,
      label: id,
      type: ObjectiveType.INDEFINITE,
      status: ObjectiveStatus.NOT_STARTED,
      parentId,
      parentPath: parentId,
      sortOrder: 0
    }
  });
  assertDatafnMutationSucceeded(await datafn.objective.mutate([
    objective(OLD_PARENT),
    objective(NEW_PARENT),
    objective(SIBLING, NEW_PARENT),
    objective(MOVED, OLD_PARENT)
  ]));
  saves.writes.length = 0;
  return {
    writes: saves.writes,
    release,
    requested,
    holdAt(request: string) {
      heldRequest = request;
    }
  };
}

async function connectOtherAccount(name: string) {
  const saves = recordWrites();
  cleanups.push(await connectDatafnRemote(`user:test-objective-${name}-other`, saves.observe));
  await vi.waitFor(() => expect(canSaveFocus(true)).toBe(true));
  return saves.writes;
}

async function readObjective(filters: Record<string, unknown>) {
  const result = await datafn.objective.query({ select: ["*"], filters });
  return result.data as IObjective[];
}

function renderNestedList() {
  const objective = writable({ id: OLD_PARENT, children: [] });
  const panel = render(SubGoalsPanel, { objective: objective as unknown as IActiveObjectiveStore });
  cleanups.push(() => panel.unmount());
  expect(addFromNestedList.getMockImplementation()).toBeDefined();
}

describe("moving an objective", () => {
  it.each([
    { stage: "source read", request: SOURCE_READ, saved: [] },
    { stage: "parent read", request: `read ${NEW_PARENT}`, saved: [] },
    { stage: "unrelate", request: `unrelate ${OLD_PARENT}`, saved: ["unrelate", "relate", "merge"] }
  ])("belongs to the account session that started it (switch during the $stage)", async ({ stage, request, saved }) => {
    const name = stage.replace(" ", "-");
    const starting = await connectStartingAccount(name);
    starting.holdAt(request);
    const moving = updateObjectiveParent(thumb(MOVED), thumb(NEW_PARENT));
    cleanups.push(() => Promise.allSettled([moving]));
    await vi.waitFor(() => expect(starting.requested).toHaveBeenCalled());

    const otherWrites = await connectOtherAccount(name);
    starting.release();
    expect(await moving).toBe(false);
    await datafn.flushAll();

    expect(otherWrites).toEqual([]);
    expect(await readObjective({ id: MOVED })).toEqual([]);
    expect(starting.writes.map(({ operation }) => operation)).toEqual(saved);
  });

  it("saves the new parent and the sort order", async () => {
    const { writes } = await connectStartingAccount("new-parent");
    expect(await updateObjectiveParent(thumb(MOVED), thumb(NEW_PARENT))).toBe(true);
    expect(writes).toMatchObject([
      { operation: "unrelate", id: OLD_PARENT, relations: { children: [MOVED] } },
      { operation: "relate", id: NEW_PARENT, relations: { children: [MOVED] } },
      { operation: "merge", id: MOVED, record: { sortOrder: 1 } }
    ]);
    expect(await readObjective({ id: MOVED })).toMatchObject([{ parentId: NEW_PARENT, sortOrder: 1 }]);
  });

  it("removes the parent when it moves to the top level", async () => {
    await connectStartingAccount("top-level");
    expect(await updateObjectiveParent(thumb(MOVED))).toBe(true);
    const [moved] = await readObjective({ id: MOVED });
    expect(moved.sortOrder).toBe(0);
    expect(moved.parentId ?? null).toBeNull();
  });

  it("throws when the save is refused", async () => {
    const { writes } = await connectStartingAccount("refused");
    const missing = "objective:test-missing";
    await expect(updateObjectiveParent(thumb(missing))).rejects.toThrow("DataFn mutation failed");
    expect(writes).toMatchObject([{ operation: "merge", id: missing }]);
  });
});

describe("adding a sub-objective from the nested list", () => {
  it("belongs to the account session that started it", async () => {
    const starting = await connectStartingAccount("nested-list");
    renderNestedList();
    starting.holdAt(`read ${NEW_PARENT}`);
    const adding = addFromNestedList({ id: NEW_PARENT, label: LABEL });
    cleanups.push(() => Promise.allSettled([adding]));
    await vi.waitFor(() => expect(starting.requested).toHaveBeenCalled());

    const otherWrites = await connectOtherAccount("nested-list");
    starting.release();
    await adding;
    await datafn.flushAll();

    expect(otherWrites).toEqual([]);
    expect(await readObjective({ label: LABEL })).toEqual([]);
    expect(starting.writes).toEqual([]);
  });

  it("saves its parent and path", async () => {
    await connectStartingAccount("nested-list-saved");
    renderNestedList();
    await addFromNestedList({ id: NEW_PARENT, label: LABEL });
    expect(await readObjective({ label: LABEL })).toMatchObject([
      { parentId: NEW_PARENT, parentPath: NEW_PARENT, sortOrder: 1 }
    ]);
  });
});
