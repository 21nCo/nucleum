import { buildOpenAsSplitItem } from "@nucleum/shared-state/resources/open-as-split-item";
import { requireResourceActionHost } from "@nucleum/shared-state/resources/resource-action-host";
import {
  copyActiveResourceContents,
  updateActiveResource
} from "@nucleum/shared-state/resources/active-resource.store";
import { bulkEditStore } from "@nucleum/shared-state/resources/bulkedit.store";
import { LinkType } from "@nucleum/datafn/link.type";
import {
  ResourceAccessPoint,
  AccessMode,
  type IActiveResource,
  type IResource,
  type IResourceArchivable,
  type IResourceLockable,
  type IResourceStarrable
} from "@nucleum/datafn/resource.type";
import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
import {
  determineResourceAccessMode,
  determineResourceType,
  isSameResource,
  isTrashedResource,
  resolveBulkSelectionAccessPointId,
  resolveResourceActionIcon,
  resourceInList
} from "@nucleum/datafn/resource.utils";
import {
  ContextMenuType,
  type IContextMenuItem
} from "@21n/ui/elements/contextMenu/context-menu.type";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import { copyWithToast } from "@nucleum/shared-state/notifications/copy-feedback";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
import { BulkEditor } from "@nucleum/features/records/bulk-editor";
import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";
import {
  createNucleumCopyClient,
  datafn,
  datafnRuntime,
  type NucleumDatafnRuntime
} from "@nucleum/datafn/datafn.store";
import { getJoinStoreKey } from "@datafn/core";
import { refreshSyncedResourceLists } from "./resource-sync";
import {
  isTitleReadOnly,
  startTitleRename
} from "@nucleum/features/records/title-rename";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { settleWithin } from "@nucleum/datafn/runtime-lifecycle";
import { resolveCurrentUserId } from "@nucleum/client/runtime/account/session-token";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { stripResourceMentions } from "@21n/ui/elements/markdown/markdown.utils";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { debouncer } from "@21n/shared-utils/debounce";
import { get } from "svelte/store";
import {
  flushHeldSaves,
  verifyHeldSaveAccount
} from "@nucleum/features/memory/node/held-note-saves";
import { ChangedElsewhereError, RefusedSaveError } from "./reported-save-error";

type IActionableResource = IResource &
  Partial<
    Pick<IActiveResource, "isInEditMode" | "isInReadOnlyMode" | "isInFocusMode">
  > &
  Partial<IResourceArchivable & IResourceLockable & IResourceStarrable> & {
    collections?: IRecordId[];
    url?: string;
  };

type ResourceLifecycleHooks = {
  onArchive?: (ids: IRecordId[]) => Promise<unknown> | unknown;
  onUnarchive?: (ids: IRecordId[]) => Promise<unknown> | unknown;
  onTrash?: (ids: IRecordId[]) => Promise<unknown> | unknown;
  onRestore?: (ids: IRecordId[]) => Promise<unknown> | unknown;
};

/** Tracks the pending archive date across menus for the same record. */
const pendingArchiveDates = new Map<string, Date>();
const COPY_SAVE_LIMIT_MS = 10_000;
const COPY_SAVE_TIMEOUT_MESSAGE = "Duplicate timed out. Changes are still saving.";

/** Bulk selection context of a resource shown at an access point. */
export function resolveResourceSelectionContext(
  id: IRecordId,
  accessPoint: ResourceAccessPoint,
  accessPointId?: IRecordId
) {
  return {
    resource: determineResourceType(id),
    accessPoint,
    accessPointId: resolveBulkSelectionAccessPointId(accessPoint, accessPointId)
  };
}

/**
 * Activates bulk selection for a resource's access point when another context
 * holds it, then adds the resource to the selection or removes it.
 */
export function toggleResourceSelection(
  id: IRecordId,
  accessPoint: ResourceAccessPoint,
  accessPointId?: IRecordId
) {
  const multiSelectContext = resolveResourceSelectionContext(
    id,
    accessPoint,
    accessPointId
  );
  if (!bulkEditStore.matchesContext(multiSelectContext)) {
    bulkEditStore.activate(multiSelectContext, {
      onAction: (ids, action, data) => {
        const bulkEditor = new BulkEditor(
          multiSelectContext.resource,
          bulkEditStore
        );
        bulkEditor.run(action, data);
      },
      subContext: multiSelectContext.accessPointId?.toString()
    });
  }
  const currentSelection = bulkEditStore.getState().selectedIds;
  if (currentSelection.some(resourceInList(id))) {
    bulkEditStore.select(
      currentSelection.filter((y) => !isSameResource(y, id))
    );
  } else {
    bulkEditStore.select([...currentSelection, id]);
  }
}

function isSameIdSet(left: IRecordId[], right: IRecordId[]) {
  return (
    left.length === right.length &&
    left.every((id) => right.some(resourceInList(id)))
  );
}

/**
 * Returns a function that selects a Shift+arrow range on top of what was
 * selected before the range started (`isNewRange`). A selection change made
 * elsewhere between presses, such as a click or a menu's Select, joins that
 * base: earlier picks still selected stay, picks added elsewhere join and
 * picks removed elsewhere leave, so the next press neither drops a new pick
 * nor restores a removed one.
 */
export function createRangeSelection() {
  let baseIds: IRecordId[] = [];
  let writtenIds: IRecordId[] = [];
  return (ids: IRecordId[], isNewRange: boolean) => {
    const selectedIds = bulkEditStore.getState().selectedIds;
    if (isNewRange) {
      baseIds = selectedIds;
    } else if (!isSameIdSet(selectedIds, writtenIds)) {
      baseIds = [
        ...baseIds.filter((id) => selectedIds.some(resourceInList(id))),
        ...selectedIds.filter((id) => !writtenIds.some(resourceInList(id)))
      ];
    }
    writtenIds = [
      ...baseIds.filter((id) => !ids.some(resourceInList(id))),
      ...ids
    ];
    bulkEditStore.select(writtenIds);
  };
}

/** Builds the unlink shared by the collection menu and the move transaction. */
export function collectionUnlinkMutation(id: IRecordId, collectionId: IRecordId) {
  return {
    operation: "unrelate",
    id: id.toString(),
    relations: {
      collections: [collectionId.toString()]
    },
    context: collectionId.toString()
  };
}

/** Takes a record out of a collection and returns the mutation result. */
export function removeFromCollection(id: IRecordId, collectionId: IRecordId) {
  return datafn.table(determineResourceType(id)).mutate(
    collectionUnlinkMutation(id, collectionId)
  );
}

/** Copies inline text while retaining references in embedded and media blocks. */
export function copyBlockText<T extends { body: unknown; contentType: NodeType; label?: string }>(
  block: T
): T {
  if (block.contentType === NodeType.CODE) return { ...block };
  const body = block.body;
  return {
    ...block,
    label: stripResourceMentions(block.label),
    body: typeof body === "string"
      ? stripResourceMentions(body)
      : body && typeof body === "object" && "text" in body && typeof body.text === "string"
        ? { ...body, text: stripResourceMentions(body.text) }
        : body
  };
}

type CopyEdits = Map<string, Set<() => Promise<unknown>>>;
let copyEdits: CopyEdits = new Map();
let editNamespace: string | undefined;
let isWatchingEditNamespace = false;

function resolveCopyEdits() {
  if (!isWatchingEditNamespace) {
    isWatchingEditNamespace = true;
    datafn.subscribeClient?.(resolveCopyEdits);
  }
  const namespace = datafn.currentNamespace();
  if (namespace !== editNamespace) {
    editNamespace = namespace;
    copyEdits = new Map();
  }
  return copyEdits;
}

/** Captures the account session and record at input time for a deferred save. */
export function captureCopyEditOwner(getId: () => IRecordId | undefined) {
  const edits = resolveCopyEdits();
  const id = getId()?.toString();
  return () => {
    if (edits !== resolveCopyEdits() || id !== getId()?.toString()) {
      throw new Error("The active account or record changed");
    }
  };
}

/** Lets Duplicate submit a draft from an editor before reading its record. */
export function registerCopyEdit(id: IRecordId, flush: () => Promise<unknown>) {
  const copyEdits = resolveCopyEdits();
  const key = id.toString();
  const edits = copyEdits.get(key) ?? new Set();
  edits.add(flush);
  copyEdits.set(key, edits);
  return () => {
    edits.delete(flush);
    if (!edits.size && copyEdits.get(key) === edits) copyEdits.delete(key);
  };
}

/** Lets Duplicate wait for a save already sent by a resource editor. */
export function trackCopyEdit<T>(id: IRecordId, save: Promise<T>): Promise<T> {
  const release = registerCopyEdit(id, () => save);
  void save.then(release, release);
  return save;
}

/** Lets Duplicate submit unsent input without changing the editor's normal save timing. */
export function createCopyEditInput(
  getId: () => IRecordId,
  save: () => Promise<unknown> | void
) {
  let assertOwner: (() => void) | undefined;
  let release = () => {};

  async function submit() {
    release();
    assertOwner?.();
    return save();
  }

  return {
    capture() {
      release();
      assertOwner = captureCopyEditOwner(getId);
      release = registerCopyEdit(getId(), submit);
    },
    save: () => void submit().catch((error) => logger.error({ at: "createCopyEditInput", error })),
    clear: () => release()
  };
}

/** Owns an editor's latest input until it saves, is replaced, or the editor disposes it. */
export function createCopyEditDraft<T>(
  getId: () => IRecordId | undefined,
  save: (value: T) => Promise<unknown>,
  delay?: number
) {
  type Edit = {
    registry: CopyEdits;
    id?: string;
    assertOwner: () => void;
    value: T;
    pending: boolean;
    running: boolean;
    saving?: Promise<unknown>;
    release?: () => void;
  };
  let edit: Edit | undefined;
  const report = (error: unknown) => logger.error({ at: "createCopyEditDraft", error });
  const delayed = debouncer(() => { void flush().catch(report); }, delay ?? 0);

  function cancel() {
    delayed.cancel();
    edit?.release?.();
    edit = undefined;
  }

  async function drain(active: Edit) {
    while (active === edit && active.pending) {
      active.pending = false;
      try {
        active.assertOwner();
        await save(active.value);
      } catch (error) {
        if (!active.pending) throw error;
      }
    }
    if (active === edit) cancel();
  }

  async function flush(active = edit) {
    if (!active || active !== edit) return;
    delayed.cancel();
    active.assertOwner();
    if (active.pending && !active.running) {
      active.running = true;
      active.saving = Promise.resolve().then(() => drain(active)).finally(() => {
        active.running = false;
      });
    }
    await active.saving;
  }

  return {
    schedule(value: T) {
      const id = getId()?.toString();
      const registry = resolveCopyEdits();
      if (!edit || edit.id !== id || edit.registry !== registry) {
        cancel();
        const active: Edit = {
          registry, id, assertOwner: captureCopyEditOwner(getId), value,
          pending: false, running: false
        };
        if (id) active.release = registerCopyEdit(id, () => flush(active));
        edit = active;
      }
      edit.value = value;
      edit.pending = true;
      if (delay !== undefined) delayed();
    },
    flush: () => flush(),
    retry() {
      if (edit && !edit.running) edit.pending = true;
      return flush();
    },
    dispose() {
      const active = edit;
      if (!active?.pending && !active?.running) return cancel();
      void flush().catch(report).finally(() => {
        if (edit === active) cancel();
      });
    },
    cancel
  };
}

const MAX_ATOMIC_COPY_WRITES = 100;
const MAX_COPY_BATCH_WRITES = 500;

type DirectCopyCommit = { resource: Resource; runtime: NucleumDatafnRuntime; id: IRecordId };
const directCopyListeners = new Set<(commit: DirectCopyCommit) => void>();

/** Observes atomic direct-cloud copies, which DataFn does not signal as mutations. */
export function subscribeToDirectCopyCommits(listener: (commit: DirectCopyCommit) => void) {
  directCopyListeners.add(listener);
  return () => { directCopyListeners.delete(listener); };
}

type CopyPropertyValue = {
  id: IRecordId;
  collectionId?: IRecordId;
  value: unknown;
  $relation_metadata?: { collectionId?: IRecordId; value: unknown };
};

/** Reads memberships without expanding their targets, or fails before the copy is written. */
export async function readCopyMemberships(
  runtime: NucleumDatafnRuntime,
  resource: typeof Resource.node | typeof Resource.objective,
  id: IRecordId
) {
  let memberships: Record<string, unknown> | undefined;
  if (runtime.storageDbName !== null) {
    const storage = runtime.storage;
    if (!storage || await storage.getHydrationState(resource) !== "ready") {
      throw new Error("The item's memberships are not fully available");
    }
    const [collections, propertyValues] = await Promise.all([
      storage.getJoinRows(getJoinStoreKey(resource, "collections", "collection"), id),
      storage.getJoinRows(getJoinStoreKey(resource, "propertyValues", "property"), id)
    ]);
    if (await storage.getHydrationState(resource) !== "ready") {
      throw new Error("The item's memberships are not fully available");
    }
    memberships = { collections, propertyValues };
  } else {
    memberships = await datafn.table(resource).select(id, {
      select: ["collections.#", "propertyValues.#"],
      metadata: { includeArchived: true, includeAncestorInactive: true }
    });
  }
  const readLinks = (rows: unknown) => {
    if (!Array.isArray(rows)) throw new Error("The item's memberships are not fully available");
    return rows.map((row) => {
      if (row?.from !== id || typeof row.to !== "string" || !row.to ||
          (row.collectionId != null && typeof row.collectionId !== "string")) {
        throw new Error("An item's membership could not be read");
      }
      return {
        to: row.to as IRecordId,
        collectionId: (row.collectionId ?? undefined) as IRecordId | undefined,
        value: row.value as unknown
      };
    });
  };
  return {
    collections: readLinks(memberships?.collections).map(({ to }) => to),
    propertyValues: readLinks(memberships?.propertyValues).map(({ to, collectionId, value }) => ({
      id: to, collectionId, value
    }))
  };
}

/** Checks queued edits for the records a direct transaction depends on. */
export async function hasPendingResourceEdits(
  storage: NonNullable<NucleumDatafnRuntime["storage"]>,
  ids: ReadonlySet<string>
) {
  const entries = await storage.changelogList({ includeDeferred: true, limit: 0xffff_ffff });
  return entries.some(({ mutation, settled }) => {
    const mutationIds = Array.isArray(mutation.id) ? mutation.id : [mutation.id];
    return !settled && mutationIds.some((id) => ids.has(id));
  });
}

/** Waits for the records referenced by a copy to reach the server. */
async function settleCopyTargets(runtime: NucleumDatafnRuntime, targets: IRecordId[]) {
  const storage = runtime.storage;
  if (!storage || !targets.length) return;
  const ids = new Set(targets.map(String));
  const deadline = Date.now() + 2500;
  while (await hasPendingResourceEdits(storage, ids)) {
    if (get(datafnRuntime) !== runtime || datafn.currentNamespace() !== runtime.namespace) {
      throw new Error("The active account changed");
    }
    if (!datafn.sync.getStatus().online || Date.now() >= deadline) {
      throw new Error("Could not synchronize the records referenced by the copy");
    }
    await datafn.sync.schedulePush();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Stores the copy atomically when supported, or compensates for failed batches. */
export async function writeResourceCopy<T extends {
  id: IRecordId;
  parentId?: IRecordId;
  file?: IRecordId;
}>(
  records: T[],
  collections: IRecordId[],
  propertyValues: CopyPropertyValue[],
  insertBatch?: (records: T[]) => Promise<unknown>
) {
  const [{ id }] = records;
  const runtime = get(datafnRuntime);
  const namespace = datafn.currentNamespace();
  const resource = determineResourceType(id);
  const context = ResourceActionType.DUPLICATE;
  const inserts = records.map((record) => ({
    operation: "insert", id: record.id, record, context
  }));
  const relation = collections.length || propertyValues.length ? {
    operation: "relate",
    id,
    relations: {
      ...(collections.length && {
        collections: collections.map(($ref) => ({ $ref, fromResource: resource }))
      }),
      ...(propertyValues.length && {
        propertyValues: propertyValues.map((property) => {
          const { collectionId, value } = property.$relation_metadata ?? property;
          return { $ref: property.id, fromResource: resource, collectionId, value };
        })
      })
    },
    context
  } : undefined;
  const isCurrent = () =>
    datafn.currentNamespace() === namespace && get(datafnRuntime) === runtime;

  if (!runtime || runtime.namespace !== namespace) throw new Error("The active account changed");
  const canUseLocalRuntime = () => runtime.mode === "local-only" &&
    runtime.storageDbName != null && runtime.storageDbName === get(datafnRuntime)?.storageDbName &&
    datafn.currentNamespace() === namespace;
  const refresh = async () => {
    if (!isCurrent()) return;
    try {
      if (runtime.mode === "sync") {
        await refreshSyncedResourceLists(runtime, collections);
        return;
      }
      if (isCurrent() && collections.length) {
        const { refreshCollectionItemLists } = await import("@nucleum/features/collections/collection.store");
        if (isCurrent()) await refreshCollectionItemLists(collections);
      }
    } catch (error) {
      logger.error({ at: "writeResourceCopy.refresh", error });
    }
  };
  const writes = relation ? [...inserts, relation] : inserts;
  if (runtime.mode === "sync") {
    const parent = records[0].parentId;
    await settleCopyTargets(runtime, [
      ...collections,
      ...propertyValues.map(({ id }) => id),
      ...(parent ? [parent] : []),
      ...records.flatMap(({ file }) => file ? [file] : [])
    ]);
  }
  if (!isCurrent()) throw new Error("The active account changed");
  if (runtime.mode !== "local-only" && writes.length <= MAX_ATOMIC_COPY_WRITES) {
    assertDatafnMutationSucceeded(await datafn.transact({
      atomic: true,
      steps: writes.map((mutation) => ({ mutation: { resource, version: 1, ...mutation } }))
    }));
    if (runtime.mode === "sync-direct" && isCurrent()) {
      directCopyListeners.forEach((listener) => listener({ resource, runtime, id }));
    }
    await refresh();
    return;
  }

  let isolatedClient = runtime.mode === "sync" ? await createNucleumCopyClient(runtime, "direct") : undefined;
  const table = (isolatedClient ?? datafn).table(resource);
  let attempted = 0;
  let attemptedRelation = false;
  try {
    for (let start = 0; start < inserts.length; start += MAX_COPY_BATCH_WRITES) {
      if (!isCurrent()) throw new Error("The active account changed");
      attempted = Math.min(start + MAX_COPY_BATCH_WRITES, inserts.length);
      if (insertBatch && !isolatedClient) await insertBatch(records.slice(start, attempted));
      else assertDatafnMutationSucceeded(await table.mutate(inserts.slice(start, attempted)));
    }
    if (relation) {
      if (!isCurrent()) throw new Error("The active account changed");
      attemptedRelation = true;
      assertDatafnMutationSucceeded(await table.mutate(relation));
    }
    if (!isCurrent()) throw new Error("The active account changed");
  } catch (error) {
    const undo = [
      ...(attemptedRelation ? [
        ...collections.map((collection) => collectionUnlinkMutation(id, collection)),
        ...propertyValues.map(({ id: propertyId }) => ({
          operation: "unrelate",
          id,
          relations: { propertyValues: [propertyId] }
        }))
      ] : []),
      ...records.slice(0, attempted).reverse().map(({ id }) => ({ operation: "delete", id }))
    ];
    const failures: unknown[] = [error];
    const retryLocalUndo: typeof undo = [];
    const applyUndo = async (batch: typeof undo) => {
      const cleanupTable = (isolatedClient ?? datafn).table(resource);
      assertDatafnMutationSucceeded(await cleanupTable.mutate(batch));
    };
    const undoBatchSize = runtime.mode === "local-only" ? 1 : MAX_COPY_BATCH_WRITES;
    for (let start = 0; start < undo.length; start += undoBatchSize) {
      if (!isolatedClient && !isCurrent() && !canUseLocalRuntime()) {
        try {
          isolatedClient = await createNucleumCopyClient(runtime, runtime.mode === "local-only" ? "local-cleanup" : "direct");
        } catch (connectionError) {
          failures.push(connectionError);
          break;
        }
      }
      const batch = undo.slice(start, start + undoBatchSize);
      try {
        await applyUndo(batch);
      } catch (cleanupError) {
        if (runtime.mode === "local-only" && !isolatedClient) retryLocalUndo.push(...batch);
        else failures.push(cleanupError);
      }
    }
    if (retryLocalUndo.length) {
      try {
        isolatedClient ??= await createNucleumCopyClient(runtime, "local-cleanup");
        for (const mutation of retryLocalUndo) {
          try {
            await applyUndo([mutation]);
          } catch (retryError) {
            failures.push(retryError);
          }
        }
      } catch (reopenError) {
        failures.push(reopenError);
      }
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, "The copy could not be fully removed");
    }
    throw error;
  } finally {
    if (isolatedClient) {
      await isolatedClient.destroy().catch((error) => {
        logger.error({ at: "writeResourceCopy.close", error });
      });
      await refresh();
    }
  }
  if (!isolatedClient) await refresh();
}

export class ResourceActions<T extends IActionableResource> {
  accessPoint?: ResourceAccessPoint;
  accessMode?: AccessMode;
  private lifecycle?: ResourceLifecycleHooks;
  constructor(
    private resource: T,
    params?: {
      accessPoint?: ResourceAccessPoint;
      accessMode?: AccessMode;
      lifecycle?: ResourceLifecycleHooks;
    }
  ) {
    this.resource = resource;
    this.accessPoint = params?.accessPoint;
    this.accessMode = params?.accessMode;
    this.lifecycle = params?.lifecycle;
  }

  private resourceType() {
    return determineResourceType(this.resource.id);
  }

  private mutate(
    mutation: Parameters<ReturnType<typeof datafn.table>["mutate"]>[0]
  ) {
    return datafn.table(this.resourceType()).mutate(mutation);
  }

  private merge(record: Partial<T>) {
    return this.mutate({
      operation: "merge",
      id: this.resource.id.toString(),
      record: {
        id: this.resource.id.toString(),
        ...record
      },
      context: this.accessPoint
    });
  }

  /**
   * Archives, trashes or reverses either, then gives the open record the same
   * change, as an open page keeps its own copy that does not follow the
   * database. A failed write throws and leaves the open record as it was.
   */
  private async changeLifecycle(
    operation: "archive" | "unarchive" | "trash" | "restore",
    changes: Partial<IResource & IResourceArchivable>
  ) {
    const id = this.resource.id.toString();
    const result = await this.mutate({
      operation,
      id,
      context: this.accessPoint
    });
    if (result !== undefined) assertDatafnMutationSucceeded(result);
    if (operation !== "archive" || this.resourceType() === Resource.space) {
      pendingArchiveDates.delete(id);
      updateActiveResource(id, changes);
      return;
    }

    const archiveDate = new Date();
    pendingArchiveDates.set(id, archiveDate);
    updateActiveResource(id, { ...changes, updatedAt: archiveDate });

    const updatedAt = await this.readUpdatedAt(id);
    if (pendingArchiveDates.get(id) !== archiveDate) return;
    pendingArchiveDates.delete(id);
    if (updatedAt != null) updateActiveResource(id, { updatedAt });
  }

  /**
   * The stored update time of the record, which the archived banner shows as
   * the archive date. Includes records under inactive ancestors as well as
   * records that are themselves archived or trashed.
   */
  private async readUpdatedAt(id: string) {
    try {
      const record = await datafn.table(this.resourceType()).select(id, {
        select: ["id", "updatedAt"],
        metadata: {
          includeTrashed: true,
          includeArchived: true,
          includeAncestorInactive: true
        }
      });
      return record?.updatedAt;
    } catch {
      return undefined;
    }
  }
  copyLink(): IContextMenuItem {
    return {
      label: "Copy link",
      value: ResourceActionType.COPY_LINK,
      icon: resolveResourceActionIcon(ResourceActionType.COPY_LINK),
      callback: async () => {
        await copyWithToast(
          () => requireResourceActionHost().copyLink(this.resource.id),
          {
            success: "Link copied to clipboard",
            error: "Couldn't copy the link"
          }
        );
      }
    };
  }
  copyExternalLink(): IContextMenuItem {
    return {
      label: "Copy source link",
      value: "copyExternalLink",
      icon: "copy",
      callback: async () => {
        const url = (this.resource as any)?.url;
        if (url) {
          await navigator.clipboard.writeText(url);
          toasts.success("External link copied to clipboard");
        }
      }
    };
  }
  copyContents(): IContextMenuItem {
    return {
      label: "Copy contents",
      value: ResourceActionType.COPY_CONTENTS,
      icon: resolveResourceActionIcon(ResourceActionType.COPY_CONTENTS),
      callback: async () => {
        copyActiveResourceContents(this.resource.id);
        toasts.success("Contents copied to clipboard");
      }
    };
  }
  star(): IContextMenuItem {
    return {
      label: this.resource.isStarred ? "Unstar" : "Star this resource",
      value: "star",
      icon: resolveResourceActionIcon(ResourceActionType.STAR),
      callback: async () => {
        const isStarred = !this.resource.isStarred;
        await this.merge({
          isStarred
        } as Partial<T>);
        updateActiveResource(this.resource.id, { isStarred });
      }
    };
  }
  starAsToggle(): IContextMenuItem {
    return {
      value: "star",
      label: "Star",
      activeLabel: "Starred",
      icon: resolveResourceActionIcon(ResourceActionType.STAR),
      type: ContextMenuType.SWITCH,
      initialValue: this.resource.isStarred,
      callback: async (checked: boolean) => {
        await this.merge({ isStarred: checked } as Partial<T>);
        updateActiveResource(this.resource.id, { isStarred: checked });
      }
    };
  }
  archive(): IContextMenuItem {
    return {
      value: this.resource.isArchived ? "unarchive" : "archive",
      icon: resolveResourceActionIcon(
        this.resource.isArchived
          ? ResourceActionType.UNARCHIVE
          : ResourceActionType.ARCHIVE
      ),
      callback: async () => {
        if (this.resource.isArchived) {
          await this.changeLifecycle("unarchive", { isArchived: false });
          await this.lifecycle?.onUnarchive?.([this.resource.id]);
        } else {
          await this.changeLifecycle("archive", { isArchived: true });
          await this.lifecycle?.onArchive?.([this.resource.id]);
        }
      }
    };
  }
  trash(): IContextMenuItem {
    const isTrashed = isTrashedResource(this.resource);
    return {
      value: isTrashed ? "restore" : "delete",
      icon: resolveResourceActionIcon(
        isTrashed ? ResourceActionType.RESTORE : ResourceActionType.DELETE
      ),
      callback: async () => {
        if (isTrashed) {
          await this.changeLifecycle("restore", {
            trashedAt: null,
            trashedBy: null
          });
          await this.lifecycle?.onRestore?.([this.resource.id]);
        } else {
          await this.changeLifecycle("trash", {
            trashedAt: new Date(),
            trashedBy: await resolveCurrentUserId().catch(() => null)
          });
          await this.lifecycle?.onTrash?.([this.resource.id]);
        }
      }
    };
  }
  /**
   * The Select action as a list, empty where bulk selection has no toolbar actions,
   * such as cards shown inside a space.
   */
  selectIfSupported(
    accessPoint: ResourceAccessPoint,
    accessPointId?: IRecordId
  ): IContextMenuItem[] {
    if (accessPoint === ResourceAccessPoint.SPACE) return [];
    return [this.select(accessPoint, accessPointId)];
  }
  /**
   * Action triggered from either resource browser or library page.
   * @returns
   */
  select(
    accessPoint: ResourceAccessPoint,
    accessPointId?: IRecordId
  ): IContextMenuItem {
    const multiSelectContext = resolveResourceSelectionContext(
      this.resource.id,
      accessPoint,
      accessPointId
    );
    const state = bulkEditStore.getState();
    const selectedItems = state.selectedIds;
    const isSameSelectionContext =
      bulkEditStore.matchesContext(multiSelectContext);
    return {
      label:
        isSameSelectionContext &&
        selectedItems.some(resourceInList(this.resource.id))
          ? "Unselect"
          : "Select",
      value: ResourceActionType.SELECT,
      icon: "check-circle",
      callback: async () => {
        toggleResourceSelection(this.resource.id, accessPoint, accessPointId);
      }
    };
  }
  edit(context: ResourceAccessPoint): IContextMenuItem {
    return {
      label: this.resource.isInEditMode ? "Exit edit mode" : "Edit",
      value: ResourceActionType.EDIT,
      icon: this.resource.isInEditMode ? "exit-edit" : "edit",
      callback: async () => {
        if (context != ResourceAccessPoint.SELF) {
          requireResourceActionHost().open(
            this.resource.id,
            context === ResourceAccessPoint.BROWSER
              ? undefined
              : AccessMode.PAGE,
            {
              searchParams: {
                [AppSearchParam.EDIT]: true
              }
            }
          );
        } else {
          updateActiveResource(this.resource.id, {
            isInEditMode: !this.resource.isInEditMode
          });
        }
      }
    };
  }
  /**
   * Edit item of a resource edited inline, such as a note, which has no edit
   * mode: `focus` puts the caret in its open editor.
   */
  editInline(focus: () => void): IContextMenuItem {
    return {
      label: "Edit",
      value: ResourceActionType.EDIT,
      icon: "edit",
      callback: async () => {
        focus();
      }
    };
  }
  /** Duplicate action supplied by the resource that owns the copy operation. */
  duplicate(copy: () => Promise<unknown>): IContextMenuItem[] {
    if (isTrashedResource(this.resource)) return [];
    return [
      {
        label: "Duplicate",
        value: ResourceActionType.DUPLICATE,
        icon: resolveResourceActionIcon(ResourceActionType.DUPLICATE),
        callback: async () => {
          try {
            const registry = resolveCopyEdits();
            const edits = [...(registry.get(this.resource.id.toString()) ?? [])];
            const isDirectNote = determineResourceType(this.resource.id) === Resource.node &&
              get(datafnRuntime)?.mode === "sync-direct";
            const deadline = Date.now() + COPY_SAVE_LIMIT_MS;
            if (isDirectNote && edits.length) {
              const verified = await settleWithin(verifyHeldSaveAccount(editNamespace), COPY_SAVE_LIMIT_MS);
              if (verified === undefined) return void toasts.error("Couldn't check the account for this item. Try again.");
              if (!verified) throw new Error("The account for the open drafts could not be confirmed");
            }
            if (resolveCopyEdits() !== registry) throw new Error("The active account changed");
            const saves = edits.map((flush) => flush());
            if (isDirectNote && edits.length) flushHeldSaves();
            const saved = Promise.all(saves.map(async (save) => {
              try {
                await save;
              } catch (error) {
                if (!isDirectNote ||
                  !(error instanceof RefusedSaveError || error instanceof ChangedElsewhereError)) throw error;
              }
            }));
            if (isDirectNote) {
              if (!(await settleWithin(saved, Math.max(0, deadline - Date.now()))))
                return void toasts.error(COPY_SAVE_TIMEOUT_MESSAGE);
            } else await saved;
            if (resolveCopyEdits() !== registry) {
              throw new Error("The active account changed");
            }
            await copy();
            toasts.success("Copy created");
          } catch (error) {
            logger.error({ at: "ResourceActions.duplicate", error });
            toasts.error("Couldn't duplicate this item");
          }
        }
      }
    ];
  }
  /**
   * Rename item of an open resource, or none while its title is read-only:
   * puts the cursor in the title the user can see. `paneId` is the pane it is
   * open in, for a resource that also shows its title in the body.
   */
  rename(paneId?: string): IContextMenuItem[] {
    if (isTitleReadOnly(this.resource)) return [];
    return [
      {
        label: "Rename",
        value: "rename",
        icon: "edit",
        callback: async () => {
          startTitleRename(this.resource.id, paneId);
        }
      }
    ];
  }
  toggleReadMode(): IContextMenuItem {
    return {
      value: ResourceActionType.TOGGLE_READ_MODE,
      label: "Read mode",
      icon: resolveResourceActionIcon(ResourceActionType.TOGGLE_READ_MODE),
      type: ContextMenuType.SWITCH,
      initialValue: this.resource.isInReadOnlyMode,
      callback: async (checked: boolean) => {
        updateActiveResource(this.resource.id, {
          isInReadOnlyMode: checked
        });
      }
    };
  }
  toggleFocusMode(): IContextMenuItem {
    return {
      value: GlobalEvent.FOCUS_MODE,
      label: "Focus",
      activeLabel: "Focused",
      icon: "circle",
      type: ContextMenuType.SWITCH,
      initialValue: this.resource.isInFocusMode,
      callback: async (checked: boolean) => {
        updateActiveResource(this.resource.id, {
          isInFocusMode: checked
        });
      }
    };
  }
  toggleLock(): IContextMenuItem {
    return {
      value: ResourceActionType.LOCK,
      label: "Lock",
      activeLabel: "Locked",
      icon: "lock-open",
      activeIcon: "lock",
      type: ContextMenuType.SWITCH,
      initialValue: this.resource.isLocked,
      callback: async (checked: boolean) => {
        await this.merge({
          isLocked: checked
        } as Partial<T>);
      }
    };
  }
  /**
   * @deprecated - use openAsSplit instead
   */
  openAsSplitv1(): IContextMenuItem {
    return {
      value: "open-as-split",
      icon: "split-screen",
      callback: async () => {
        requireResourceActionHost().open(
          this.resource.id,
          AccessMode.BESIDE_BASE
        );
      }
    };
  }
  /** Opens the resource in a split, or closes its split (see {@link buildOpenAsSplitItem}). */
  openAsSplit(): IContextMenuItem {
    return buildOpenAsSplitItem(this.resource.id, {
      open: (id, accessMode) =>
        requireResourceActionHost().open(id, accessMode),
      close: (props) => requireResourceActionHost().close(props)
    });
  }
  maximize(): IContextMenuItem {
    const searchParams = new URLSearchParams(window.location.search);
    const maxSearchParam =
      !!searchParams.get(AppSearchParam.MAX) &&
      searchParams.get(AccessMode.PAGE) === this.resource.id.toString();
    const currentMode = determineResourceAccessMode(this.resource.id);
    return {
      value: "open-in-full-screen",
      label: maxSearchParam ? "Minimize" : "Maximize",
      icon: maxSearchParam ? "exitfullscreen" : "fullscreen",
      callback: async () => {
        requireResourceActionHost().maximize(currentMode, this.resource.id);
      }
    };
  }
  unlink(contextId: IRecordId): IContextMenuItem {
    const isCollection =
      determineResourceType(contextId) === Resource.collection;
    return {
      label: isCollection ? "Remove from collection" : "Unlink",
      value: ResourceActionType.UNLINK,
      icon: resolveResourceActionIcon(ResourceActionType.UNLINK),
      callback: async () => {
        if (isCollection) {
          await removeFromCollection(this.resource.id, contextId);
          return;
        }
        const resource = determineResourceType(this.resource.id);
        await datafn.table(resource).mutate({
          operation: "unrelate",
          id: this.resource.id.toString(),
          relations: {
            links: [
              {
                $ref: contextId.toString(),
                linkType: LinkType.DIRECT
              }
            ]
          },
          context: contextId.toString()
        } as any);
        const contextResource = determineResourceType(contextId);
        if (contextResource !== Resource.unknown) {
          await datafn.table(contextResource).mutate({
            operation: "unrelate",
            id: contextId.toString(),
            relations: {
              links: [
                {
                  $ref: this.resource.id.toString(),
                  linkType: LinkType.DIRECT
                }
              ]
            },
            context: contextId.toString()
          } as any);
        }
      }
    };
  }
  /**
   * "Move to..." item of a resource shown in a collection, or none where
   * `contextId` is not a collection. Its value differs from an objective's
   * "Move", which picks a parent objective.
   */
  moveTo(contextId?: IRecordId): IContextMenuItem[] {
    if (!contextId || determineResourceType(contextId) !== Resource.collection)
      return [];
    return [
      {
        label: "Move to...",
        value: "moveTo",
        icon: "move",
        callback: async () => {
          const host = requireResourceActionHost();
          if (!host.requestMove)
            throw new Error("Moving an item is not available here");
          host.requestMove({
            item: { id: this.resource.id },
            collectionId: contextId
          });
        }
      }
    ];
  }
  link(): IContextMenuItem {
    return {
      label: "Add a link",
      value: ResourceActionType.LINK,
      icon: resolveResourceActionIcon(ResourceActionType.LINK),
      callback: async () => {
        requireResourceActionHost().requestLink({
          items: [this.resource.id]
        });
      }
    };
  }
  addToCollection(): IContextMenuItem {
    return {
      label: "Add to collection",
      value: "addToCollection",
      icon: resolveResourceActionIcon(ResourceActionType.ADD_TO),
      callback: async () => {
        requireResourceActionHost().requestLink({
          label: "Add to collection",
          resource: Resource.collection,
          items: [this.resource.id]
        });
      }
    };
  }
}
