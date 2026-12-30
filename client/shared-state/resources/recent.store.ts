import { isSameResource } from "@nucleum/datafn/resource.utils";
import { ObservableStore } from "@nucleum/datafn/observable-store";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import { resourceInList } from "@nucleum/datafn/resource.utils";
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
type LateListener = { load: number; stop: () => void };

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

/** How long before that limit tables that became ready are read locally. */
const READY_READ_MS = 1_000;

/** Shared recent-record state, loaded on first use and ordered by timestamp. */
export class RecentsStore extends ObservableStore<IRecentsStore> {
  private readonly LIMIT = 20;
  private loading: Promise<void> | undefined;
  /** The number of the load that was started last. */
  private latestLoad = 0;
  /** The number of the load that callers wait for, or 0 when none runs. */
  private runningLoad = 0;
  private timedOutLoad = 0;
  /** Whether the load that ended last missed some resources. */
  private isLoadFailed = false;
  /** Loads up to this number belong to an earlier session. */
  private endedLoad = 0;
  /** The number of the latest load that read each resource. */
  private readBy = new Map<Resource, number>();
  /** Late-result callbacks and the load each caller was waiting for. */
  private lateListeners = new Map<() => void, LateListener>();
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
    this.runningLoad = 0;
    this.endedLoad = this.latestLoad;
    this.isLoadFailed = false;
    this.lateListeners.forEach(({ stop }) => stop());
    this.replaceWith(new Map());
    this.publish(false);
  }

  /**
   * Loads the recent records of all product resources on first use. Later
   * calls share that load. It never rejects: a failed
   * load adds nothing to the list and hides nothing, and the next call tries
   * again. A load that misses some resources shows the others and is also tried
   * again. A load without an answer in time counts as failed, but its answer is
   * still taken when it comes later. `onLateRows` is called when rows arrive
   * after the returned promise has timed out. Aborting `signal` withdraws it.
   */
  ensureLoaded(onLateRows?: () => void, signal?: AbortSignal): Promise<void> {
    const id = this.loading ? this.runningLoad : this.latestLoad + 1;
    const loading = this.loading ?? this.startLoad();
    if (onLateRows && !signal?.aborted) {
      void loading.then(() => {
        if (signal?.aborted || id <= this.endedLoad || id !== this.timedOutLoad) return;
        this.lateListeners.get(onLateRows)?.stop();
        const stop = () => {
          this.lateListeners.delete(onLateRows);
          signal?.removeEventListener("abort", stop);
        };
        this.lateListeners.set(onLateRows, { load: id, stop });
        signal?.addEventListener("abort", stop, { once: true });
      });
    }
    return loading;
  }

  private startLoad(): Promise<void> {
    const id = ++this.latestLoad;
    this.runningLoad = id;
    const readyRows: RecentsLoad["rows"] = new Map();
    const answeredRows: RecentsLoad["rows"] = new Map();
    const loading = new Promise<void>((resolve) => {
      let timeoutError: Error | undefined;
      const finish = (load: RecentsLoad) => {
        this.finishLoad(id, load);
        resolve();
      };
      const readReady = async () => {
        const rows = await this.readReadyTables(readyRows);
        const newRows = new Map(
          [...rows].filter(([type]) => !readyRows.has(type))
        );
        newRows.forEach((entries, type) => readyRows.set(type, entries));
        if (timeoutError) this.finishLoad(id, { rows: newRows, error: timeoutError });
      };
      const readTimer = setTimeout(readReady, ANSWER_LIMIT_MS - READY_READ_MS);
      const timer = setTimeout(() => {
        const error = new Error("No answer to the recents request in time");
        timeoutError = error;
        this.timedOutLoad = id;
        finish({ rows: new Map([...answeredRows, ...readyRows]), error });
        void readReady();
      }, ANSWER_LIMIT_MS);
      void this.queryAll(readyRows, (rows) => {
        rows.forEach((entries, type) => answeredRows.set(type, entries));
        if (!timeoutError) return;
        const newRows = new Map(
          [...rows].filter(([type]) => !readyRows.has(type))
        );
        this.finishLoad(id, { rows: newRows, error: timeoutError });
      })
        .catch((error): RecentsLoad => ({
          rows: new Map([...answeredRows, ...readyRows]),
          error
        }))
        .then((load) => {
          clearTimeout(readTimer);
          clearTimeout(timer);
          if (this.timedOutLoad === id) this.timedOutLoad = 0;
          finish(load);
        });
    });
    this.loading = loading;
    this.publish(false);
    return loading;
  }

  /**
   * Takes the rows of a load, except for resources that a newer load has read
   * and after the session ended. A failed load keeps the known rows of the
   * resources it did not read.
   */
  private finishLoad(id: number, { rows, error }: RecentsLoad) {
    if (id <= this.endedLoad) return;
    const isRunning = id === this.runningLoad;
    const isReadLater = (type: Resource) => (this.readBy.get(type) ?? 0) > id;
    const taken = [...rows].filter(([type]) => !isReadLater(type));
    if (!isRunning && taken.length === 0) return;
    if (isRunning) this.runningLoad = 0;
    if (isRunning || !error) this.isLoadFailed = Boolean(error);
    if (!error) {
      this.loading ??= Promise.resolve();
    } else if (isRunning) {
      logger.error({ at: "recentsStore.ensureLoaded" }, error);
      this.loading = undefined;
    }
    const kept = [...this.loaded].filter(([type]) => error || isReadLater(type));
    const hasNewRows = taken.some(([type, entries]) => this.loaded.get(type) !== entries);
    this.loaded = new Map([...kept, ...taken]);
    taken.forEach(([type]) => this.readBy.set(type, id));
    this.publish(isRunning || this.get().isInitialized);
    const listeners = hasNewRows ? [...this.lateListeners.keys()] : [];
    if (!error) {
      for (const { load, stop } of this.lateListeners.values()) {
        if (load <= id) stop();
      }
    }
    listeners.forEach((listener) => listener());
  }

  /**
   * Reads the tables locally that are ready now but not yet among the rows. It
   * never rejects: without an answer from the device there are no more rows.
   */
  private async readReadyTables(
    known: RecentsLoad["rows"]
  ): Promise<RecentsLoad["rows"]> {
    const storage = get(datafnRuntime)?.storage;
    if (!storage) return new Map();
    try {
      const missing = (requireRecentsHost().resources() ?? []).filter(
        (resource) => !known.has(resource)
      );
      const [ready] = await splitByReadiness(missing, storage);
      return (await this.queryBatch(ready)).rows;
    } catch {
      return new Map();
    }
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

  /**
   * Whether loading failed and this resource was never read in this session,
   * so that an empty list does not mean that there are no such records.
   */
  isReadMissing(type: Resource): boolean {
    return this.isLoadFailed && !this.readBy.has(type);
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
    this.readBy = new Map(
      [...rows.keys()].map((type) => [type, this.latestLoad])
    );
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
   * Reads ready tables locally. With unsent edits, DataFn overlays the edits
   * only on single-table queries, so those queries run together for the other
   * resources. Otherwise the other resources share a single request.
   */
  private async queryAll(
    readyRows: RecentsLoad["rows"],
    onAnswer: (rows: RecentsLoad["rows"]) => void
  ): Promise<RecentsLoad> {
    const resources = requireRecentsHost().resources() ?? [];
    const storage = get(datafnRuntime)?.storage;
    if (!storage) return this.queryBatch(resources);
    const [ready, others] = await splitByReadiness(resources, storage);
    const localQuery = this.queryBatch(ready, readyRows);
    const changes = others.length
      ? await storage
          .changelogList({ limit: ALL_CHANGES, includeDeferred: true })
          .catch(() => undefined)
      : [];
    const needsOverlay = !changes || changes.some(
      (change) => !change.settled && !change.repairPending && !change.staging
    );
    const remoteQuery = needsOverlay
      ? this.queryIndividually(others, onAnswer)
      : this.queryBatch(others).then((answer) => {
          onAnswer(answer.rows);
          return answer;
        });
    const [local, remote] = await Promise.all([localQuery, remoteQuery]);
    const [nowReady] = await splitByReadiness(others, storage);
    const late = await this.queryBatch(nowReady);
    return {
      rows: new Map([...remote.rows, ...local.rows, ...readyRows, ...late.rows]),
      error:
        local.error ?? late.error ??
        (others.some((type) => !remote.rows.has(type) && !late.rows.has(type))
          ? remote.error
          : undefined)
    };
  }

  /** Keeps successful single-table answers when another table fails or times out. */
  private async queryIndividually(
    resources: Resource[],
    onAnswer: (rows: RecentsLoad["rows"]) => void
  ): Promise<RecentsLoad> {
    const rows: RecentsLoad["rows"] = new Map();
    let error: unknown;
    await Promise.all(
      resources.map(async (type) => {
        try {
          const entries = toRecentEntries(type, await this.recentResources(type));
          rows.set(type, entries);
          onAnswer(new Map([[type, entries]]));
        } catch (cause) {
          error ??= cause;
        }
      })
    );
    return { rows, error };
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
