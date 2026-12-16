import { Resource } from "@nucleum/datafn/resource.enum";
import {
  type ICurrentFocusItem,
  type IFocusItemsStore,
  type IFocusItem
} from "@nucleum/features/focus/session.type";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { appEvents } from "@nucleum/shared-state/events/app-events.store";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { PointronEvent } from "@nucleum/shared-state/events/focus-event.enum";
import { datafn } from "@nucleum/datafn/datafn.store";
import { ObservableStore } from "@nucleum/datafn/observable-store";
import { isSameResource, resourceInList } from "@nucleum/datafn/resource.utils";
import {
  ObjectiveStatus,
  type IObjective
} from "@nucleum/features/focus/goals/goal.type";
import { resolveUnixTimestamp } from "@21n/shared-utils/time.utils";
import { getUtcSafeDay } from "@21n/ui/elements/datetime/datetime.utils";
import type { ITaskCapture } from "@nucleum/features/focus/tasks/task.type";
import { StoreDataType } from "@nucleum/schema/legacy/store-data-type.enum";
import { generateSHA256Hash } from "@21n/shared-utils/crypto.utils";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";

const seedFocusItemsStore: IFocusItemsStore = {
  items: [],
  removedItems: []
};

/** Identifies the exact pre-bind list a specific session is allowed to recover. */
export async function fingerprintFocusItems(
  sessionId: string,
  list: IFocusItemsStore
) {
  const itemFields = (item: IFocusItem) => [
    item.id,
    item.parentObjectiveId ?? null,
    item.tasks ?? [],
    item.blocks?.map(({ start, end }) => [start, end]) ?? []
  ];
  try {
    return await generateSHA256Hash(
      JSON.stringify([
        sessionId,
        list.sessionId ?? null,
        list.items.map(itemFields),
        (list.removedItems ?? []).map(itemFields)
      ])
    );
  } catch (error) {
    logger.error({ at: "fingerprintFocusItems", error });
    return null;
  }
}

/** Owns persisted active and removed focus items independently of the timer. */
export class FocusItemsStore extends ObservableStore<IFocusItemsStore> {
  isInitialized = false;
  private pendingWrites = 0;
  private refreshAfterWrites = false;
  private binding?: Promise<void>;
  private refresh?: Promise<boolean>;
  private refreshAgain = false;
  private signal = datafn.kv.signal<IFocusItemsStore>(
    Resource.sessionFocusItems,
    { defaultValue: { ...seedFocusItemsStore } }
  );

  constructor(
    private readonly onObjectiveSelected: (id: IRecordId) => void,
    private readonly getRunningSessionId: () => string | undefined,
    private readonly getRecoveryFingerprint: () => string | null | undefined
  ) {
    super(Resource.sessionFocusItems, StoreDataType.KVO);
    this._set({ ...seedFocusItemsStore });
    this.signal.subscribe((value) => {
      if (this.pendingWrites > 0) {
        this.refreshAfterWrites = true;
        return;
      }
      const sessionId = this.get().sessionId;
      if (this.refresh) {
        this.refreshAgain = true;
      } else if (sessionId && sessionId !== value.sessionId) {
        void this.refreshPersistedItems();
      } else {
        this.loader(value);
      }
    });
  }

  /** Shares an authoritative read between editors and signal callbacks. */
  private refreshPersistedItems() {
    return (this.refresh ??= this.loadPersistedItems());
  }

  /** Re-reads after a competing signal and applies only an unsuperseded result. */
  private async loadPersistedItems() {
    try {
      do {
        this.refreshAgain = false;
        const current = this.get();
        const value = await datafn.kv.get<IFocusItemsStore>(
          Resource.sessionFocusItems
        );
        if (
          !this.refreshAgain &&
          this.pendingWrites === 0 &&
          this.get() === current
        ) {
          this.loader(value ?? { ...seedFocusItemsStore });
          return true;
        }
      } while (this.refreshAgain);
    } catch (error) {
      logger.error({ at: "loadPersistedFocusItems", error });
    } finally {
      this.refresh = undefined;
    }
    return false;
  }

  loader(data: IFocusItemsStore) {
    if (!data.items) data.items = [];
    if (!data.removedItems) data.removedItems = [];
    this.isInitialized = true;
    this._set({ ...data });
  }

  /** Recovers only the persisted list identified at start while the same timer runs. */
  private async editItems<T>(edit: (items: IFocusItemsStore) => T) {
    const runningSessionId = this.getRunningSessionId();
    const hasPreviousOwner = (items: IFocusItemsStore) =>
      items.sessionId != null && items.sessionId !== runningSessionId;
    if (runningSessionId && hasPreviousOwner(this.get())) {
      if (this.binding) await this.binding;
      if (this.getRunningSessionId() !== runningSessionId) return;
      let refreshed = await this.refreshPersistedItems();
      let current = this.get();
      while (hasPreviousOwner(current)) {
        const expected = this.getRecoveryFingerprint();
        if (!expected || !refreshed) return;
        const actual = await fingerprintFocusItems(runningSessionId, current);
        if (this.refresh) refreshed = await this.refresh;
        if (this.getRunningSessionId() !== runningSessionId) return;
        const latest = this.get();
        if (latest === current) {
          if (actual !== expected || !refreshed) return;
          break;
        }
        current = latest;
      }
      if (this.getRunningSessionId() !== runningSessionId) return;
    }
    return edit(this.get());
  }

  /** Reports a refused edit and restores a failed optimistic edit if it is still current. */
  private async saveItemEdit<T>(
    edit: (items: IFocusItemsStore) =>
      | { patch?: Partial<IFocusItemsStore>; result: T }
      | undefined
  ): Promise<T | false> {
    try {
      const result = await this.editItems(async (current) => {
        const change = edit(current);
        if (!change) return;
        if (!change.patch) return change.result;
        const write = this.modify(change.patch);
        const optimistic = this.get();
        let saved = false;
        try {
          saved = (await write)?.ok === true;
          if (saved) return change.result;
        } finally {
          if (!saved && this.get() === optimistic) this._set(current);
        }
      });
      if (result !== undefined) return result;
    } catch (error) {
      logger.error({ at: "saveFocusItemEdit", error });
    }
    toasts.error("Couldn't save the focus item change. Try again.");
    return false;
  }

  private async modify(
    n: Partial<IFocusItemsStore>,
    params: {
      isPersist?: boolean;
      isDebouncedPersist?: boolean;
      isPreventCachingDefault?: boolean;
    } = {
      isPersist: true
    }
  ) {
    const current = this.get();
    const next = { ...current, ...n };
    const editsItems = n.items !== undefined || n.removedItems !== undefined;
    if (editsItems && n.sessionId === undefined) {
      next.sessionId = this.getRunningSessionId() ?? current.sessionId;
    }
    this._set(next);
    if (params.isPreventCachingDefault) return;
    const patch =
      editsItems || n.sessionId !== undefined
        ? {
            ...n,
            sessionId: next.sessionId ?? null,
            items: next.items,
            removedItems: next.removedItems ?? []
          }
        : n;
    if (params.isDebouncedPersist) {
      return datafn.kv.merge(Resource.sessionFocusItems, patch, {
        debounceMs: 3000
      });
    }
    if (params.isPersist) return this.persistItems(patch);
  }

  private async persistItems(patch: Partial<IFocusItemsStore>) {
    this.pendingWrites++;
    try {
      return await datafn.kv.merge(Resource.sessionFocusItems, patch);
    } finally {
      this.pendingWrites--;
      if (this.pendingWrites === 0 && this.refreshAfterWrites) {
        this.refreshAfterWrites = false;
        void this.refreshPersistedItems();
      }
    }
  }

  /** Keeps the prior owner in memory until the start bind succeeds. */
  bindSession(sessionId: string) {
    const binding = this.saveBinding(sessionId).finally(() => {
      if (this.binding === binding) this.binding = undefined;
    });
    this.binding = binding;
    return binding;
  }

  private async saveBinding(sessionId: string) {
    const current = this.get();
    try {
      const result = await this.persistItems({
        sessionId,
        items: current.items,
        removedItems: current.removedItems ?? []
      });
      if (
        result.ok &&
        this.get() === current &&
        this.getRunningSessionId() === sessionId
      ) {
        this._set({ ...current, sessionId });
      }
    } catch (error) {
      logger.error({ at: "bindFocusItemsSession", error });
    }
  }

  reset(isPersist: boolean = false) {
    logger.log({ context: "focus items store - reset" });
    this.modify(
      { sessionId: null, items: [], removedItems: [] },
      {
        isPersist
      }
    );
  }

  async refreshRecents(items: { id: IRecordId; startUnix: number }[]) {
    const objectivesResult = await datafn.objective.query({
      select: ["*", "children.*", "tasks.*"],
      filters: {
        id: { $in: items.map((x) => x.id.toString()) },
        status: {
          $ne: ObjectiveStatus.COMPLETED
        }
      }
    });
    const newRecents = items
      .map((x) => {
        const objective = (
          objectivesResult.data as IObjective[] | undefined
        )?.find(resourceInList(x.id));
        if (!objective) return;
        return {
          id: x.id,
          item: objective,
          startUnix: x.startUnix
        };
      })
      .filter(
        (recent): recent is { id: string; item: any; startUnix: number } =>
          Boolean(recent && recent.id && recent.item)
      );
    this.modify({ recents: newRecents });
  }

  async addNewTask(label: string, objectiveId?: IRecordId) {
    let id = generateResourceId(Resource.task);
    if (!(await this.addTask(id, objectiveId))) return [];
    const task: ITaskCapture = {
      id,
      label,
      isChecked: false,
      dateUnix: resolveUnixTimestamp(getUtcSafeDay(new Date())),
      ...(objectiveId && { objectiveId })
    };
    appStore.addToRecents({
      record: task,
      type: Resource.task,
      timestamp: new Date()
    });
    await datafn.task.mutate({
      operation: "insert",
      id: id.toString(),
      record: task
    });
    return [task];
  }

  async addTask(id: IRecordId, objectiveId?: IRecordId) {
    const added = await this.editItems((n) => {
      if (n.items.some(resourceInList(id)))
        throw new Error("Task already exists");
      let blocks:
        | {
            start: number;
            end: number;
          }[]
        | undefined = undefined;
      const removedTask = n.removedItems?.find(resourceInList(id));
      if (removedTask) {
        n.removedItems =
          n.removedItems?.filter((item) => !isSameResource(item, id)) ?? [];
        blocks = removedTask.blocks ?? [];
      }

      if (objectiveId && !n.items.some(resourceInList(objectiveId))) {
        const removedObjective = n.removedItems?.find(
          resourceInList(objectiveId)
        );
        if (removedObjective) {
          n.removedItems =
            n.removedItems?.filter(
              (item) => !isSameResource(item, objectiveId)
            ) ?? [];
          n.items.push({ ...removedObjective, tasks: [] });
        } else {
          n.items.push({ id: objectiveId, tasks: [], blocks: [] });
        }
      }

      this.modify({
        items: [
          ...(n.items.map((x: IFocusItem) => {
            if (objectiveId && isSameResource(x.id, objectiveId))
              x.tasks = [...(x.tasks ?? []), id];
            return x;
          }) ?? []),
          {
            id,
            tasks: [],
            blocks: [...(blocks ?? [])]
          }
        ]
      });
      if (objectiveId) this.onObjectiveSelected(objectiveId);
      return true;
    });
    return added ?? false;
  }

  async addObjective(id: IRecordId) {
    return this.editItems((n) => {
      if (n.items.some(resourceInList(id))) return true;

      const removedObjective = n.removedItems?.find(resourceInList(id));
      if (removedObjective) {
        n.removedItems =
          n.removedItems?.filter((item) => !isSameResource(item, id)) ?? [];
        n.items.push(removedObjective);
      } else {
        n.items.push({ id, tasks: [], blocks: [] });
      }
      this.modify({ items: n.items, removedItems: n.removedItems });
      this.onObjectiveSelected(id);
      return true;
    });
  }
  async resetToPresetObjectives(ids: IRecordId[]) {
    return this.editItems(() => {
      const items = ids.map((id) => ({ id, tasks: [], blocks: [] }));
      this.modify({ items });
      this.onObjectiveSelected(ids[0]);
      appEvents.publish(PointronEvent.REFRESH_FOCUSITEMS);
    });
  }

  /** Saves a completed block unless the verified list no longer contains the item. */
  appendFocusBlock(id: IRecordId, block: { start: number; end: number }) {
    return this.saveItemEdit((n) => {
      if (!n.items.some(resourceInList(id))) return { result: true };
      const items = n.items.map((item) =>
        isSameResource(item.id, id)
          ? { ...item, blocks: [...(item.blocks ?? []), block] }
          : item
      );
      return { patch: { items }, result: true };
    });
  }

  /** Archives a removed item and its active block in the same write. */
  removeFocusItem(id: IRecordId, focus?: ICurrentFocusItem & { end: number }) {
    return this.saveItemEdit((n) => {
      const removedItem = n.items.find((item) => isSameResource(item.id, id));
      if (!removedItem) return;
      const parentObjectiveId = n.items.find((item) =>
        item.tasks?.some(resourceInList(id))
      )?.id;

      const items: IFocusItem[] = [];
      const removedItems = [...(n.removedItems ?? [])];
      let removedFocus = false;
      for (const item of n.items) {
        const isTarget = isSameResource(item.id, id);
        if (isTarget || removedItem.tasks?.some(resourceInList(item.id))) {
          const archived = { ...item };
          if (isTarget && parentObjectiveId) {
            archived.parentObjectiveId = parentObjectiveId;
          }
          if (focus && isSameResource(item.id, focus.id)) {
            archived.blocks = [
              ...(item.blocks ?? []),
              { start: focus.start, end: focus.end }
            ];
            removedFocus = true;
          }
          removedItems.push(archived);
        } else {
          items.push(
            item.tasks?.length
              ? { ...item, tasks: item.tasks.filter((taskId) => !isSameResource(taskId, id)) }
              : item
          );
        }
      }

      return { patch: { items, removedItems }, result: { removedFocus } };
    });
  }

  async propagateDependencyChanges(data: any) {
    logger.log({
      context: "propagateDependencyChanges to focusItemsStore",
      data
    });
  }

  resolveCount(items: IFocusItem[]) {
    return items.length;
  }

  /** Moves an item only when the active list can be edited. */
  rearrangeFocusItems(fromId: IRecordId, toId: IRecordId) {
    return this.saveItemEdit((n) => {
      if (
        !fromId ||
        !toId ||
        !n.items.some(resourceInList(fromId)) ||
        !n.items.some(resourceInList(toId))
      ) {
        return;
      }
      const items = [...n.items];
      const fromIndex = items.findIndex((item) =>
        isSameResource(item.id, fromId)
      );
      const toIndex = items.findIndex((item) => isSameResource(item.id, toId));
      const [movedItem] = items.splice(fromIndex, 1);
      items.splice(toIndex, 0, movedItem);
      return { patch: { items }, result: true };
    });
  }

  /** Moves a task within its objective only when the active list can be edited. */
  rearrangeTasksInObjective(
    objectiveId: IRecordId,
    fromId: IRecordId,
    toId: IRecordId
  ) {
    return this.saveItemEdit((n) => {
      const objectiveItem = n.items.find(resourceInList(objectiveId));
      if (
        !objectiveItem ||
        !objectiveItem.tasks ||
        objectiveItem.tasks.length === 0
      ) {
        return;
      }
      const fromIndex = objectiveItem.tasks.findIndex(resourceInList(fromId));
      const toIndex = objectiveItem.tasks.findIndex(resourceInList(toId));
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= objectiveItem.tasks.length ||
        toIndex >= objectiveItem.tasks.length
      ) {
        return;
      }
      const tasks = [...objectiveItem.tasks];
      const [movedTask] = tasks.splice(fromIndex, 1);
      tasks.splice(toIndex, 0, movedTask);

      const items = n.items.map((item) => {
        if (isSameResource(item.id, objectiveId)) {
          return { ...item, tasks };
        }
        return item;
      });
      return { patch: { items }, result: true };
    });
  }
}
