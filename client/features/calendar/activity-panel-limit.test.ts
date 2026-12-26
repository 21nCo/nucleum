import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nucleumDatafnSchema } from "@nucleum/schema";
import { datafn, destroyNucleumDatafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import {
  createDayActivitySignal,
  type DayActivityEntry
} from "@nucleum/features/calendar/column/day-activity";
import {
  createDirectServer,
  openDirectDatafn,
  refuseOverRateLimit
} from "../../../tests/fixtures/direct-datafn";

const resources = [Resource.node, Resource.task, Resource.event];
const sharedFields = ["id", "createdAt", "trashedAt"];
let server: ReturnType<typeof createDirectServer>;

function hasUnknownField(query: { resource: string; select: string[] }) {
  const schema = nucleumDatafnSchema.resources.find(
    ({ name }) => name === query.resource
  );
  const known = [
    ...sharedFields,
    ...(schema?.fields ?? []).map(({ name }) => name as string)
  ];
  return query.select.some((field) => !known.includes(field));
}

function shown(entries: DayActivityEntry[]) {
  return entries.map(({ action, record }) => `${action} ${record.id}`);
}

beforeEach(async () => {
  server = createDirectServer();
  await openDirectDatafn();
  server.requests.length = 0;
  server.intercept = ({ endpoint, body }) => {
    if (endpoint !== "query" || !Array.isArray(body)) return undefined;
    if (body.some((query) => query.limit > 100)) {
      return Response.json(
        { ok: false, error: { code: "LIMIT_EXCEEDED", message: "limit>100" } },
        { status: 400 }
      );
    }
    if (body.some(hasUnknownField)) {
      return Response.json(
        { ok: false, error: { code: "DFQL_UNKNOWN_FIELD", message: "select" } },
        { status: 400 }
      );
    }
    return Response.json({
      ok: true,
      result: body.map((query) => ({
        data: [
          {
            id: `${query.resource}:${query.sort[0].slice(1)}`,
            label: "Test",
            createdAt: 1,
            trashedAt: 2
          }
        ],
        nextCursor: null
      }))
    });
  };
});

afterEach(async () => {
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

describe("Activity tab of a day", () => {
  it("shows created and deleted items from one accepted read", async () => {
    const signal = createDayActivitySignal(resources, new Date(2026, 0, 5));
    const values: DayActivityEntry[][] = [];
    const stop = signal.subscribe((value) => values.push(value));

    await vi.waitFor(() => expect(values).toHaveLength(1));

    expect(signal.error).toBeNull();
    expect(shown(values[0])).toEqual([
      "Created node:createdAt",
      "Deleted node:trashedAt",
      "Created task:createdAt",
      "Deleted task:trashedAt",
      "Created event:createdAt",
      "Deleted event:trashedAt"
    ]);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].body).toHaveLength(6);
    stop();
  });

  it("names the time zone of the day, which the server cannot know", async () => {
    const signal = createDayActivitySignal(resources, new Date(2026, 0, 5));
    const stop = signal.subscribe(() => {});
    await vi.waitFor(() => expect(server.requests).toHaveLength(1));

    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    const zones = server.requests[0].body.map(
      (query: { temporal: { timezone?: string } }) => query.temporal.timezone
    );
    expect(new Set(zones)).toEqual(new Set([timeZone]));
    stop();
  });

  it("reads again when an item is renamed, not when its text is typed", async () => {
    const signal = createDayActivitySignal(resources, new Date(2026, 0, 5));
    let updates = 0;
    const stop = signal.subscribe(() => updates++);
    await vi.waitFor(() => expect(updates).toBe(1));
    const reads = () =>
      server.requests.filter(({ endpoint }) => endpoint === "query").length;

    const merge = (record: Record<string, unknown>) =>
      datafn.node.mutate({ operation: "merge", id: "node:one", record });
    await merge({ body: "Typed" });
    await merge({ label: "Renamed" });
    await vi.waitFor(() => expect(updates).toBe(2));

    expect(reads()).toBe(2);
    stop();
  });

  it("stops loading and reports the error when the read is refused", async () => {
    server.intercept = () => refuseOverRateLimit();
    const signal = createDayActivitySignal(resources, new Date(2026, 0, 5));
    let updates = 0;
    const stop = signal.subscribe(() => updates++);

    expect(signal.loading).toBe(true);
    await vi.waitFor(() => expect(updates).toBe(1));

    expect(signal.loading).toBe(false);
    expect(signal.error?.code).toBe("RATE_LIMITED");
    stop();
  });
});
