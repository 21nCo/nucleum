import { Resource } from "@nucleum/datafn/resource.enum";
import {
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
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { isAccountMismatch } from "@nucleum/datafn/resource-error";
import { ObservableStore } from "@nucleum/datafn/observable-store";
import { isSameResource, resourceInList } from "@nucleum/datafn/resource.utils";
import {
  ObjectiveStatus,
  type IObjective
} from "@nucleum/features/focus/goals/goal.type";
import { resolveUnixTimestamp } from "@21n/shared-utils/time.utils";
import { getUtcSafeDay } from "@21n/ui/elements/datetime/datetime.utils";
import type { ITaskCapture } from "@nucleum/features/focus/tasks/task.type";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { StoreDataType } from "@nucleum/schema/legacy/store-data-type.enum";
import { focusAccountWrites } from "./preferences.store";

const seedFocusItemsStore: IFocusItemsStore = {
  items: [],
  removedItems: []
};
const focusItemSaveFailed = "Couldn't save the focus item change. Try again.";

/** Owns persisted active and removed focus items independently of the timer. */
export class FocusItemsStore extends ObservableStore<IFocusItemsStore> {
  isInitialized = false;
  private signal = datafn.kv.signal<IFocusItemsStore>(
    Resource.sessionFocusItems,
    { defaultValue: { ...seedFocusItemsStore } }
  );
  private accountWrites = focusAccountWrites(this.signal, focusItemSaveFailed);

  constructor(private readonly onObjectiveSelected: (id: IRecordId) => void) {
    super(Resource.sessionFocusItems, StoreDataType.KVO);
    this._set({ ...seedFocusItemsStore });
    this.accountWrites.subscribe((value) => {
      this.loader(value);
    });
  }

  /** Shows the current account's items, or an empty list while it loads. */
  loader(data: IFocusItemsStore | undefined) {
    this.isInitialized = data !== undefined;
    this._set({
      ...data,
      items: data?.items ?? [],
      removedItems: data?.removedItems ?? []
    });
  }

  async modify(
    patch: Partial<IFocusItemsStore>,
    params: {
      isPersist?: boolean;
      isDebouncedPersist?: boolean;
      isPreventCachingDefault?: boolean;
    } = {
      isPersist: true
    }
  ) {
    const modify = () => {
      this._set({ ...this.get(), ...patch });
      if (params.isPreventCachingDefault) return;
      if (params.isDebouncedPersist || params.isPersist) {
        return datafn.kv.merge(
          Resource.sessionFocusItems,
          patch as Record<string, unknown>,
          params.isDebouncedPersist ? { debounceMs: 3000 } : undefined
        );
      }
    };
    if (params.isPreventCachingDefault || (!params.isDebouncedPersist && !params.isPersist)) {
      return modify();
    }
    return this.accountWrites.run(modify);
  }

  /** Builds relative edits from the list that belongs to the waiting action. */
  private editItems(change: (current: IFocusItemsStore) => Partial<IFocusItemsStore> | undefined) {
    return this.accountWrites.run(() => {
      const patch = change(this.get());
      if (patch) return this.modify(patch);
    });
  }

  /** Shows one message when any of these saves is refused, unless the account changed. */
  private async reportRefusal(...saves: Promise<unknown>[]) {
    const account = datafn.currentNamespace();
    try {
      await Promise.all(
        saves.map(async (save) => assertDatafnMutationSucceeded(await save))
      );
    } catch (error) {
      logger.error({ at: "saveFocusItems", error });
      if (account === datafn.currentNamespace() && !isAccountMismatch(error))
        toasts.error(focusItemSaveFailed);
    }
  }

  reset(isPersist: boolean = false) {
    logger.log({ context: "focus items store - reset" });
    this.modify(
      { items: [], removedItems: [] },
      {
        isPersist
      }
    );
  }

  async refreshRecents(items: { id: IRecordId; startUnix: number }[]) {
    const account = datafn.currentNamespace();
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
    if (account === datafn.currentNamespace()) this.modify({ recents: newRecents });
  }

  async addNewTask(label: string, objectiveId?: IRecordId) {
    const tasks = await this.accountWrites.run(() =>
      this.createAndListTask(label, objectiveId)
    );
    return tasks ?? [];
  }

  /** Creates the task and its list entry in the same account. */
  private async createAndListTask(label: string, objectiveId?: IRecordId) {
    const account = datafn.currentNamespace();
    const id = generateResourceId(Resource.task);
    const listing = this.listTask(id, objectiveId);
    await Promise.resolve();
    if (account !== datafn.currentNamespace()) {
      await listing.catch(() => undefined);
      return [];
    }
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
    const creation = datafn.task.mutate({
      operation: "insert",
      id: id.toString(),
      record: task
    });
    this.reportRefusal(listing, creation);
    await creation.catch(() => undefined);
    return [task];
  }

  async addTask(id: IRecordId, objectiveId?: IRecordId) {
    return this.accountWrites.run(() => {
      this.reportRefusal(this.listTask(id, objectiveId));
      return true;
    });
  }

  private listTask(id: IRecordId, objectiveId?: IRecordId) {
    const { items: currentItems, removedItems: currentRemovedItems } = this.get();
    const n = { items: [...currentItems], removedItems: currentRemovedItems };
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

    const saving = this.modify({
      items: [
        ...n.items.map((item) =>
          objectiveId && isSameResource(item.id, objectiveId)
            ? { ...item, tasks: [...(item.tasks ?? []), id] }
            : item
        ),
        {
          id,
          tasks: [],
          blocks: [...(blocks ?? [])]
        }
      ],
      ...(n.removedItems !== currentRemovedItems && { removedItems: n.removedItems })
    });
    if (objectiveId) this.onObjectiveSelected(objectiveId);
    return saving;
  }

  async addObjective(id: IRecordId) {
    return this.accountWrites.run(() => {
      this.listObjective(id);
      return true;
    });
  }

  private listObjective(id: IRecordId) {
    const current = this.get();
    const n = { ...current, items: [...current.items] };
    if (n.items.some(resourceInList(id))) return;

    const removedObjective = n.removedItems?.find(resourceInList(id));
    if (removedObjective) {
      n.removedItems =
        n.removedItems?.filter((item) => !isSameResource(item, id)) ?? [];
      n.items.push(removedObjective);
    } else {
      n.items.push({ id, tasks: [], blocks: [] });
    }
    this.reportRefusal(this.modify(n));
    this.onObjectiveSelected(id);
  }
  async resetToPresetObjectives(ids: IRecordId[]) {
    await this.accountWrites.run(() => {
      this.modify({ items: ids.map((id) => ({ id, tasks: [], blocks: [] })) });
      this.onObjectiveSelected(ids[0]);
      appEvents.publish(PointronEvent.REFRESH_FOCUSITEMS);
    });
  }

  async appendFocusBlock(id: IRecordId, block: { start: number; end: number }) {
    return this.editItems(({ items }) => ({
      items: items.map((item) => isSameResource(item.id, id)
        ? { ...item, blocks: [...(item.blocks ?? []), block] }
        : item)
    }));
  }

  async removeFocusItem(id: IRecordId) {
    return this.editItems((current) => this.removedItemChange(current, id));
  }

  private removedItemChange(n: IFocusItemsStore, id: IRecordId) {
    const removedItem = n.items.find((item) => isSameResource(item.id, id));
    if (!removedItem) return;
    const parentObjectiveId = n.items.find((item) =>
      item.tasks?.some(resourceInList(id))
    )?.id;

    const itemsToRemove = n.items
      .filter(
        (item) =>
          isSameResource(item.id, id) ||
          removedItem.tasks?.some(resourceInList(item.id))
      )
      .map((item) =>
        isSameResource(item.id, id) && parentObjectiveId
          ? { ...item, parentObjectiveId }
          : item
      );
    const items = n.items.filter(
      (item) =>
        !isSameResource(item.id, id) &&
        !removedItem.tasks?.some(resourceInList(item.id))
    );

    return {
      removedItems: [...(n.removedItems ?? []), ...itemsToRemove],
      items: items.map((item) => item.tasks?.length
        ? { ...item, tasks: item.tasks.filter((task) => !isSameResource(task, id)) }
        : item)
    };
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

  async rearrangeFocusItems(fromId: IRecordId, toId: IRecordId) {
    await this.editItems((current) => this.reorderedItems(current, fromId, toId));
  }

  private reorderedItems(n: IFocusItemsStore, fromId: IRecordId, toId: IRecordId) {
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
    return { items };
  }

  async rearrangeTasksInObjective(
    objectiveId: IRecordId,
    fromId: IRecordId,
    toId: IRecordId
  ) {
    await this.editItems((current) => this.reorderedTasks(current, objectiveId, fromId, toId));
  }

  private reorderedTasks(n: IFocusItemsStore, objectiveId: IRecordId, fromId: IRecordId, toId: IRecordId) {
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
    return { items };
  }
}
