import type { DatafnSignal } from "@datafn/core";
import { time } from "@datafn/client";
import { datafn } from "@nucleum/datafn/datafn.store";
import { PAGED_LIST_MAX_REQUEST_LIMIT } from "@nucleum/datafn/paged-list.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { rootNodeTypeList } from "@nucleum/features/memory/node/node.type";
import { subscribeToChanges } from "@nucleum/shell/topNav/contextZone/visible-signal";

const REFRESH_DELAY_MS = 300;

/** Fields whose change can alter what the list shows. */
const SHOWN_FIELDS = ["label", "event", "contentType", "trashedAt"];

export type DayActivityRecord = {
  id: string;
  label?: unknown;
  event?: unknown;
  createdAt?: Date | string | number;
  trashedAt?: Date | string | number;
};

export type DayActivityEntry = {
  action: "Created" | "Deleted";
  resource: Resource;
  record: DayActivityRecord;
};

function resolveFilters(resource: Resource) {
  if (resource !== Resource.node) return undefined;
  return {
    contentType: { $in: [...rootNodeTypeList] },
    metaType: { $is_empty: true },
    creationContext: { $is_empty: true }
  };
}

function resolveFields(resource: Resource, dateField: string) {
  const fields = ["id", "label", dateField];
  return resource === Resource.event ? [...fields, "event"] : fields;
}

/**
 * The day as this device sees it. Without a zone the server cuts days in UTC,
 * which moves a local midnight onto the day before.
 */
function resolveDayWindow(field: string, date: Date) {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  return time.day(field, date, { timezone: timeZone });
}

function createReads(resources: Resource[], date: Date) {
  return resources.flatMap((resource) => [
    {
      action: "Created" as const,
      resource,
      query: {
        resource,
        version: datafn.table(resource).version,
        select: resolveFields(resource, "createdAt"),
        filters: resolveFilters(resource),
        temporal: resolveDayWindow("createdAt", date),
        sort: ["-createdAt"],
        limit: PAGED_LIST_MAX_REQUEST_LIMIT
      }
    },
    {
      action: "Deleted" as const,
      resource,
      query: {
        resource,
        version: datafn.table(resource).version,
        select: resolveFields(resource, "trashedAt"),
        filters: resolveFilters(resource),
        metadata: { includeTrashed: true },
        temporal: resolveDayWindow("trashedAt", date),
        sort: ["-trashedAt"],
        limit: PAGED_LIST_MAX_REQUEST_LIMIT
      }
    }
  ]);
}

/**
 * A live list of what was created and deleted on a day. All resources are read
 * in one request, at most {@link PAGED_LIST_MAX_REQUEST_LIMIT} records each,
 * and read again when one of them changes in a way the list shows.
 */
export function createDayActivitySignal(
  resources: Resource[],
  date: Date
): DatafnSignal<DayActivityEntry[]> {
  const reads = createReads(resources, date);
  const handlers = new Set<(value: DayActivityEntry[]) => void>();
  let value: DayActivityEntry[] | undefined;
  let error: DatafnSignal<DayActivityEntry[]>["error"] = null;
  let isReading = false;
  let isReadAgain = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopListening: (() => void) | undefined;

  function publish() {
    handlers.forEach((handler) => handler(value ?? []));
  }

  async function read() {
    if (isReading) {
      isReadAgain = true;
      return;
    }
    isReading = true;
    isReadAgain = false;
    try {
      const results = (await datafn.query(
        reads.map(({ query }) => query)
      )) as { data?: DayActivityRecord[] }[];
      value = reads.flatMap(({ action, resource }, index) =>
        (results[index]?.data ?? []).map((record) => ({
          action,
          resource,
          record
        }))
      );
      error = null;
    } catch (cause) {
      const { code, message } = (cause ?? {}) as {
        code?: string;
        message?: string;
      };
      error = {
        code: code ?? "INTERNAL",
        message: message ?? "Could not read the day's activity"
      } as typeof error;
    }
    isReading = false;
    publish();
    if (isReadAgain) scheduleRead();
  }

  function scheduleRead() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (handlers.size > 0) void read();
    }, REFRESH_DELAY_MS);
  }

  function listen() {
    return subscribeToChanges(resources, (event) => {
      const fields = Object.keys(
        (event as { record?: object }).record ?? {}
      );
      if (
        event.action === "merge" &&
        !fields.some((field) => SHOWN_FIELDS.includes(field))
      ) {
        return;
      }
      scheduleRead();
    });
  }

  function stop() {
    clearTimeout(timer);
    stopListening?.();
    stopListening = undefined;
  }

  return {
    get: () => value ?? [],
    subscribe(handler) {
      handlers.add(handler);
      if (handlers.size === 1 && reads.length > 0) {
        stopListening = listen();
        void read();
      }
      return () => {
        handlers.delete(handler);
        if (handlers.size === 0) stop();
      };
    },
    get loading() {
      return isReading && value === undefined;
    },
    get refreshing() {
      return isReading && value !== undefined;
    },
    get error() {
      return error;
    },
    get nextCursor() {
      return null;
    },
    dispose() {
      handlers.clear();
      stop();
    }
  };
}
