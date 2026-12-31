import { afterEach, beforeEach, vi } from "vitest";
import {
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { BaseProduct } from "@nucleum/schema/product.type";

type DatafnAccount = NonNullable<
  Parameters<typeof initializeNucleumDatafn>[0]["account"]
>;

export type DirectRequest = {
  endpoint: string;
  body: any;
  /** The account the request names, if it does. */
  account: string | null;
};

type StoredRecord = Record<string, any>;

/** Answers as the server of the running test, because the shared auth client keeps the first `fetch` it gets. */
let answerRequest: typeof fetch;
const fetchFromServer: typeof fetch = (input, init) => answerRequest(input, init);

/** The account signed in in the browser, which another tab can change. */
let signedInUser: string | undefined;

/** Signs in to an account in another tab, or signs out there. */
export function signInElsewhere(userId?: string) {
  signedInUser = userId;
}

/** The answer of a server over its rate limit, with its `Retry-After` seconds. */
export function refuseOverRateLimit(retryAfterSeconds?: number) {
  return Response.json(
    { ok: false, error: { code: "RATE_LIMITED", message: "Too many requests" } },
    {
      status: 429,
      headers:
        retryAfterSeconds === undefined
          ? {}
          : { "Retry-After": String(retryAfterSeconds) }
    }
  );
}

/** The answer of a server that turns a request down for good. */
export function refuse(code = "FORBIDDEN") {
  return Response.json(
    { ok: false, error: { code, message: "No" } },
    { status: 403 }
  );
}

/**
 * Stands in for the account server behind a device without offline storage:
 * keeps records in memory, notes every request, and lets a test answer one
 * itself through `intercept`.
 */
export function createDirectServer() {
  const records = new Map<string, StoredRecord>();
  const requests: DirectRequest[] = [];
  const server = {
    records,
    requests,
    intercept: undefined as
      | ((request: DirectRequest) => Response | Promise<Response | undefined> | undefined)
      | undefined,
    mutations: () =>
      requests
        .filter(({ endpoint }) => endpoint === "mutation")
        .map(({ body }) => body as any[])
  };

  /** Refuses saves for good, all of them or those with a change that matches. */
  function refuseForGood(
    isRefused: (change: any) => boolean = () => true,
    code = "FORBIDDEN"
  ) {
    server.intercept = ({ endpoint, body }) =>
      endpoint === "mutation" && [body].flat().some(isRefused)
        ? refuse(code)
        : undefined;
  }

  /** Refuses the next saves over the rate limit, for five seconds each. */
  function refuseForNow(times = Number.POSITIVE_INFINITY) {
    let left = times;
    server.intercept = ({ endpoint }) =>
      endpoint === "mutation" && left-- > 0 ? refuseOverRateLimit(5) : undefined;
  }

  /** Answers no request at all, as without a connection. */
  function goOffline() {
    server.intercept = () => {
      throw new TypeError("Failed to fetch");
    };
  }

  /** Holds the next save until the returned call lets it go, to the server or to `answer`. */
  function holdNextSave(answer?: Response) {
    let release = () => {};
    const released = new Promise<Response | undefined>((resolve) => {
      release = () => resolve(answer);
    });
    server.intercept = ({ endpoint }) => {
      if (endpoint !== "mutation") return undefined;
      server.intercept = undefined;
      return released;
    };
    return release;
  }

  /** The properties saved here, as the server returns them for `propertyValues.*#`. */
  function readPropertyRows({ properties, propertyValues = [] }: StoredRecord) {
    if (!properties) return {};
    const kept = propertyValues.filter(({ id }: { id: string }) => !(id in properties));
    const saved = Object.entries(properties).map(([id, value]) => ({
      id,
      label: "Field",
      $relation_metadata: { value }
    }));
    return { propertyValues: [...kept, ...saved] };
  }

  /** `parent` as the server returns it: its record for `parent.*`, left out with other relations only. */
  function readParent({ parent, ...record }: StoredRecord, fields: string[] = []) {
    if (fields.includes("parent.*")) return { ...record, parent: records.get(parent) ?? null };
    return fields.some((field) => field.includes(".")) ? record : { ...record, parent };
  }

  function select(query: any) {
    const filter = query.filters?.id;
    const ids: string[] | undefined =
      typeof filter === "string"
        ? [filter]
        : (filter?.$in ?? filter?.in ?? (filter?.eq ? [filter.eq] : undefined));
    const data = [...records.values()].filter(
      (record) =>
        record.id.startsWith(`${query.resource}:`) &&
        (!ids || ids.includes(record.id))
    ).map((record) => ({ ...readParent(record, query.select), ...readPropertyRows(record) }));
    return { data, nextCursor: null };
  }

  function mutate(mutation: any) {
    const stored = records.get(mutation.id);
    if (mutation.operation === "insert" && stored) {
      const error = { code: "CONFLICT", message: "Exists", path: "id" };
      return { ok: false, errors: [error] };
    }
    const next: StoredRecord = { ...stored, ...mutation.record, id: mutation.id };
    if (mutation.operation === "trash") next.trashedAt = 1;
    for (const target of mutation.relations?.propertyValues ?? []) {
      next.properties = { ...next.properties, [target.$ref]: target.value };
    }
    records.set(mutation.id, next);
    return { ok: true, errors: [], affectedIds: [mutation.id] };
  }

  answerRequest = async (input, init) => {
    const endpoint = String(input).split("/").pop() ?? "";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const account = new Headers(init?.headers).get("x-nucleum-account");
    const request = { endpoint, body, account };
    requests.push(request);
    const answer = await server.intercept?.(request);
    if (answer) return answer;
    if (endpoint === "session") {
      const session = signedInUser ? { id: "test-session", actorId: signedInUser } : null;
      return Response.json({ ok: true, requestId: "test-request", data: { session } });
    }
    if (account && signedInUser && account !== `user:${signedInUser}`)
      return refuse("ACCOUNT_MISMATCH");
    const run = (item: any) =>
      endpoint === "mutation" ? mutate(item) : select(item);
    const result = Array.isArray(body) ? body.map(run) : run(body);
    return Response.json({ ok: true, result });
  };
  vi.stubGlobal("fetch", fetchFromServer);
  return Object.assign(server, { refuseForGood, refuseForNow, goOffline, holdNextSave });
}

/** Whether the browser would ask before the page closes. */
export function isAskedBeforeLeaving() {
  const event = new Event("beforeunload", { cancelable: true });
  return !window.dispatchEvent(event);
}

export function hideTab() {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Opens DataFn for an account on a device without offline storage. */
export function openDirectDatafn(userId = "user-one") {
  signedInUser = userId;
  return initializeNucleumDatafn({
    product: BaseProduct.NUCLEUM,
    account: { dataMode: "CLOUD" as DatafnAccount["dataMode"], userId },
    dapId: "test-device",
    env: "test",
    isOfflinabilityEnabled: false
  });
}

export const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/**
 * Runs each test of a file against its own server, without offline storage and
 * on a clock moved with {@link pass}. `prepare` runs before the clock stops.
 */
export function useDirectDatafn(
  prepare?: (server: ReturnType<typeof createDirectServer>) => unknown
) {
  const test = {} as { server: ReturnType<typeof createDirectServer> };
  beforeEach(async () => {
    test.server = createDirectServer();
    await openDirectDatafn();
    await prepare?.(test.server);
    test.server.requests.length = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(async () => {
    test.server.intercept = undefined;
    await pass(60_000);
    vi.useRealTimers();
    await destroyNucleumDatafn();
    vi.unstubAllGlobals();
  });
  return test;
}
