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
  storage: NonNullable<NucleumDatafnRuntime["storage"]>
): Promise<Resource[][]> {
  const states = await Promise.all(
    resources.map((resource) => storage.getHydrationState(resource))
  );
  return [
    resources.filter((_, index) => states[index] === "ready"),
    resources.filter((_, index) => states[index] !== "ready")
  ];
}

/** Shared recent-record state, loaded on first use and ordered by timestamp. */
export class RecentsStore extends ObservableStore<IRecentsStore> {
  private readonly LIMIT = 20;
  private loading: Promise<void> | undefined;
  /** Records opened before or since a failed load, hidden until a retry. */
  private openedBeforeRetry: RecentEntry[] | undefined;
  constructor() {
    super("records-recents");
    this.set({ recents: [], isInitialized: false });
  }

  /**
   * Empties the list for a new session without sending a request. A load that
   * is still running no longer changes the list.
   */
  reset() {
    this.loading = undefined;
    this.openedBeforeRetry = undefined;
    this.set({ recents: [], isInitialized: false });
  }

  /**
   * Loads the recent records of all product resources on first use, with at
   * most one request. Later calls share that load. It never rejects: a failed
   * load leaves the list empty and keeps the opened records for the next call,
   * which tries again. A load that misses some resources shows the others and
   * is also tried again.
   */
  ensureLoaded(): Promise<void> {
    if (this.loading) return this.loading;
    const loading: Promise<void> = this.queryAll().then(
      ({ entries, error }) => {
        if (this.loading !== loading) return;
        if (error) {
          logger.error({ at: "recentsStore.ensureLoaded" }, error);
          this.loading = undefined;
        }
        this.update((state) => ({
          recents: mergeRecentEntries(state.recents, entries),
          isInitialized: true
        }));
      },
      (error) => {
        if (this.loading !== loading) return;
        logger.error({ at: "recentsStore.ensureLoaded" }, error);
        this.loading = undefined;
        this.openedBeforeRetry = this.get().recents;
        this.set({ recents: [], isInitialized: true });
      }
    );
    this.loading = loading;
    const recents = this.openedBeforeRetry ?? this.get().recents;
    this.openedBeforeRetry = undefined;
    this.set({ recents, isInitialized: false });
    return loading;
  }

  async refresh(resources: Resource[]) {
    let recents: RecentEntry[] = [];
    for (const resource of resources) {
      try {
        const data = await this.recents(resource);
        recents = [...recents, ...toRecentEntries(resource, data)];
      } catch (error) {
        logger.error({ at: "recentsStore.refresh", resource }, error);
      }
    }
    this.openedBeforeRetry = undefined;
    this.set({ recents, isInitialized: true });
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
    const withRecord = (recents: RecentEntry[]) => [
      { type: params.type, timestamp, record },
      ...recents.filter((entry) => !isSameResource(entry.record, record))
    ];
    if (this.openedBeforeRetry) {
      this.openedBeforeRetry = withRecord(this.openedBeforeRetry);
      return;
    }
    this.update((state) => ({ ...state, recents: withRecord(state.recents) }));
  }

  /**
   * Reads the tables that are ready on this device locally and all others in
   * one request, because DataFn sends a whole array query to the server when
   * one of its tables is not ready. Rejects only when nothing could be read.
   */
  private async queryAll(): Promise<{
    entries: RecentEntry[];
    error?: unknown;
  }> {
    const resources = requireRecentsHost().resources() ?? [];
    const storage = get(datafnRuntime)?.storage;
    const batches = (
      storage ? await splitByReadiness(resources, storage) : [resources]
    ).filter((batch) => batch.length > 0);
    const results = await Promise.allSettled(
      batches.map((batch) => this.queryBatch(batch))
    );
    const loaded = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : []
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed && loaded.length === 0) throw failed.reason;
    return { entries: loaded.flat(), error: failed?.reason };
  }

  private async queryBatch(resources: Resource[]): Promise<RecentEntry[]> {
    const results = (await datafn.query(
      resources.map((resource) => ({ resource, ...this.recentQuery() }))
    )) as Array<{ data?: any[] }>;
    return resources.flatMap((resource, index) =>
      toRecentEntries(resource, results[index]?.data ?? [])
    );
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
