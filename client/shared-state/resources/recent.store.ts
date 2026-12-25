import { isSameResource } from "@nucleum/datafn/resource.utils";
import { ObservableStore } from "@nucleum/datafn/observable-store";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import { resourceInList } from "@nucleum/datafn/resource.utils";
import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
import type { IRecentsStore } from "@nucleum/shared-state/resources/recent.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import {
  datafn,
  datafnRuntime,
  type NucleumDatafnRuntime
} from "@nucleum/datafn/datafn.store";
import { get } from "svelte/store";
import { requireRecentsHost } from "./recent-host";

/** Normalizes persisted timestamps and excludes invalid date values. */
function resolveTimestamp(value: unknown): Date | null {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }
  return null;
}

type RecentEntry = IRecentsStore["recents"][number];

type RecentsStorage = NonNullable<NucleumDatafnRuntime["storage"]>;

/** Query rows of every resource that was read, and the error if one was not. */
type RecentsLoad = { rows: Map<Resource, RecentEntry[]>; error?: unknown };

/** Dates records by their last update and drops those without a valid date. */
function toRecentEntries(type: Resource, records: any[]): RecentEntry[] {
  return records.flatMap((record) => {
    const timestamp = resolveTimestamp(record.updatedAt);
    return timestamp ? [{ type, record, timestamp }] : [];
  });
}

/** Joins both lists, keeping the later entry of a record that is in both. */
function mergeRecentEntries(opened: RecentEntry[], loaded: RecentEntry[]) {
  const isSameEntry = (entry: RecentEntry, other: RecentEntry) =>
    isSameResource(entry.record, other.record);
  const current = opened.filter(
    (entry) =>
      !loaded.some(
        (other) =>
          isSameEntry(entry, other) && other.timestamp > entry.timestamp
      )
  );
  return [
    ...current,
    ...loaded.filter(
      (entry) => !current.some((other) => isSameEntry(entry, other))
    )
  ];
}

/** Separates the resources whose local table is ready from all others. */
async function splitByReadiness(
  resources: Resource[],
  storage: RecentsStorage
): Promise<Resource[][]> {
  const states = await Promise.all(
    resources.map((resource) => storage.getHydrationState(resource))
  );
  return [
    resources.filter((_, index) => states[index] === "ready"),
    resources.filter((_, index) => states[index] !== "ready")
  ];
}

/** The largest count IndexedDB accepts, which DataFn uses to list all edits. */
const ALL_CHANGES = 4294967295;

/** How long a load may stay without an answer before it counts as failed. */
const ANSWER_LIMIT_MS = 10_000;

/** Applies one unsynced edit to a queried record, or drops a deleted one. */
function applyPendingEdit(
  record: any,
  mutation: Record<string, unknown>,
  timestampMs: number
) {
  switch (mutation.operation) {
    case "delete":
      return undefined;
    case "trash":
      return { ...record, trashedAt: new Date(timestampMs) };
    case "restore":
      return { ...record, trashedAt: null };
    case "archive":
      return { ...record, isArchived: true };
    case "unarchive":
      return { ...record, isArchived: false };
    case "insert":
    case "merge":
    case "replace":
      return {
        ...record,
        ...(mutation.record as object | undefined),
        updatedAt: new Date(timestampMs)
      };
    default:
      return record;
  }
}

/**
 * Applies the unsynced edits on this device to rows from the server and drops
 * the records they delete, trash or archive. DataFn does this for a single
 * query of a table that is still loading, but not for an array query.
 */
async function withPendingEdits(
  rows: RecentsLoad["rows"],
  storage: RecentsStorage
): Promise<RecentsLoad["rows"]> {
  const changes = await storage
    .changelogList({ limit: ALL_CHANGES, includeDeferred: true })
    .catch(() => []);
  const pending = changes.filter(
    (change) => !change.settled && !change.repairPending && !change.staging
  );
  if (pending.length === 0) return rows;
  return new Map(
    [...rows].map(([resource, entries]) => [
      resource,
      toRecentEntries(
        resource,
        entries.flatMap(({ record }) => {
          const edited = pending
            .filter(
              ({ mutation }) =>
                mutation.resource === resource && mutation.id === record.id
            )
            .reduce(
              (current, { mutation, timestampMs }) =>
                current && applyPendingEdit(current, mutation, timestampMs),
              record
            );
          return edited && activeResourceFilter(edited) ? [edited] : [];
        })
      )
    ])
  );
}

/** Shared recent-record state, loaded on first use and ordered by timestamp. */
export class RecentsStore extends ObservableStore<IRecentsStore> {
  private readonly LIMIT = 20;
  private loading: Promise<void> | undefined;
  /** The number of the load that was started last. */
  private latestLoad = 0;
  /** Answers of loads up to this number are too old to change the list. */
  private outdatedLoad = 0;
  /** Records opened in this session, kept apart from the query rows. */
  private opened: RecentEntry[] = [];
  /** The query rows of the latest load. */
  private loaded: RecentsLoad["rows"] = new Map();
  constructor() {
    super("records-recents");
    this.publish(false);
  }

  /**
   * Empties the list for a new session without sending a request. A load that
   * is still running no longer changes the list.
   */
  reset() {
    this.loading = undefined;
    this.outdatedLoad = this.latestLoad;
    this.replaceWith(new Map());
    this.publish(false);
  }

  /**
   * Loads the recent records of all product resources on first use, with at
   * most one request. Later calls share that load. It never rejects: a failed
   * load adds nothing to the list and hides nothing, and the next call tries
   * again. A load that misses some resources shows the others and is also tried
   * again. A load without an answer in time counts as failed, but its answer is
   * still taken when it comes later.
   */
  ensureLoaded(): Promise<void> {
    if (this.loading) return this.loading;
    const id = ++this.latestLoad;
    const readyRows: RecentsLoad["rows"] = new Map();
    const loading = new Promise<void>((resolve) => {
      const finish = (load: RecentsLoad) => {
        this.finishLoad(id, load);
        resolve();
      };
      const timer = setTimeout(() => {
        const error = new Error("No answer to the recents request in time");
        finish({ rows: readyRows, error });
      }, ANSWER_LIMIT_MS);
      void this.queryAll(readyRows)
        .catch((error): RecentsLoad => ({ rows: new Map(), error }))
        .then((load) => {
          clearTimeout(timer);
          finish(load);
        });
    });
    this.loading = loading;
    this.publish(false);
    return loading;
  }

  /**
   * Takes the rows of a load unless a newer load or session replaced them. A
   * failed load keeps the known rows of the resources it did not read.
   */
  private finishLoad(id: number, { rows, error }: RecentsLoad) {
    if (id <= this.outdatedLoad) return;
    const isRunning = this.loading !== undefined && id === this.latestLoad;
    if (error) {
      if (!isRunning) return;
      logger.error({ at: "recentsStore.ensureLoaded" }, error);
      this.loading = undefined;
      this.loaded = new Map([...this.loaded, ...rows]);
    } else {
      this.outdatedLoad = id;
      this.loading ??= Promise.resolve();
      this.loaded = rows;
    }
    this.publish(isRunning || this.get().isInitialized);
  }

  async refresh(resources: Resource[]) {
    const rows: RecentsLoad["rows"] = new Map();
    for (const resource of resources) {
      try {
        const data = await this.recents(resource);
        rows.set(resource, toRecentEntries(resource, data));
      } catch (error) {
        logger.error({ at: "recentsStore.refresh", resource }, error);
      }
    }
    this.replaceWith(rows);
    this.publish(true);
  }

  resolve(params?: { type?: Resource; exclude?: IRecordId[] }) {
    const recents = this.get()
      .recents.map((entry) => ({
        ...entry,
        timestamp: resolveTimestamp(entry.timestamp)
      }))
      .filter((entry) => entry.record && entry.timestamp);
    if (params?.type && params.type !== Resource.everything) {
      return recents
        .filter((x) => x.type === params.type)
        .sort((a, b) => b.timestamp!.getTime() - a.timestamp!.getTime())
        .map((x) => x.record)
        .filter((x) => !params.exclude?.some(resourceInList(x.id)));
    }
    return recents
      .sort((a, b) => b.timestamp!.getTime() - a.timestamp!.getTime())
      .map((x) => x.record);
  }

  add(record: any, params: { type: Resource; timestamp: Date }) {
    const timestamp = resolveTimestamp(params.timestamp);
    if (!timestamp) return;
    const withoutRecord = (entries: RecentEntry[]) =>
      entries.filter((entry) => !isSameResource(entry.record, record));
    this.opened = [
      { type: params.type, timestamp, record },
      ...withoutRecord(this.opened)
    ];
    this.loaded.forEach((entries, type) =>
      this.loaded.set(type, withoutRecord(entries))
    );
    this.publish(this.get().isInitialized);
  }

  /** Drops the opened records and takes these query rows instead. */
  private replaceWith(rows: RecentsLoad["rows"]) {
    this.opened = [];
    this.loaded = rows;
  }

  /** Shows the opened records together with the query rows. */
  private publish(isInitialized: boolean) {
    const loaded = [...this.loaded.values()].flat();
    this.set({
      recents: mergeRecentEntries(this.opened, loaded),
      isInitialized
    });
  }

  /**
   * Reads the tables that are ready on this device locally and all others in
   * one request, because DataFn sends a whole array query to the server when
   * one of its tables is not ready. A table that becomes ready during that
   * request is read locally after it. The rows of the ready tables are also put
   * into `readyRows` at once, for a load whose request gets no answer.
   */
  private async queryAll(readyRows: RecentsLoad["rows"]): Promise<RecentsLoad> {
    const resources = requireRecentsHost().resources() ?? [];
    const storage = get(datafnRuntime)?.storage;
    if (!storage) return this.queryBatch(resources);
    const [ready, others] = await splitByReadiness(resources, storage);
    const [local, remote] = await Promise.all([
      this.queryBatch(ready, readyRows),
      this.queryBatch(others)
    ]);
    const [nowReady, unready] = await splitByReadiness(others, storage);
    const late = await this.queryBatch(nowReady);
    const edited = await withPendingEdits(
      new Map([...remote.rows].filter(([type]) => unready.includes(type))),
      storage
    );
    return {
      rows: new Map([...local.rows, ...edited, ...late.rows]),
      error:
        local.error ?? late.error ?? (unready.length ? remote.error : undefined)
    };
  }

  /** Reads these resources in one array query and never rejects. */
  private async queryBatch(
    resources: Resource[],
    rows: RecentsLoad["rows"] = new Map()
  ): Promise<RecentsLoad> {
    if (resources.length === 0) return { rows };
    try {
      const results = (await datafn.query(
        resources.map((resource) => ({ resource, ...this.recentQuery() }))
      )) as Array<{ data?: any[] }>;
      resources.forEach((resource, index) =>
        rows.set(resource, toRecentEntries(resource, results[index]?.data ?? []))
      );
      return { rows };
    } catch (error) {
      return { rows, error };
    }
  }

  private recentQuery() {
    return {
      sort: ["-updatedAt"],
      limit: this.LIMIT,
      metadata: {
        includeTrashed: false,
        includeArchived: false
      }
    };
  }

  private async recents(resource?: Resource) {
    let data: any[] = [];
    if (resource === Resource.everything) {
      const resources = requireRecentsHost().resources();
      if (!resources) return [];
      for (const resource of resources) {
        const resourceData = await this.recentResources(resource);
        data = [...data, ...(resourceData ?? [])];
      }
    } else if (resource) {
      data = (await this.recentResources(resource)) ?? [];
    }
    return data;
  }

  private async recentResources(resource: Resource) {
    const queryResult = (await datafn.table(resource).query(
      this.recentQuery() as any
    )) as { data?: any[] };
    const result = queryResult.data ?? [];
    logger.log({ at: "recentResources", resource, result });
    return result;
  }
}

/** Recent records shared by linking, record pages and application navigation. */
export const recentsStore = new RecentsStore();
