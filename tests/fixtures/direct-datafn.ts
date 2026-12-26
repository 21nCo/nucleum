import { vi } from "vitest";
import { initializeNucleumDatafn } from "@nucleum/datafn/datafn.store";
import { BaseProduct } from "@nucleum/schema/product.type";

type DatafnAccount = NonNullable<
  Parameters<typeof initializeNucleumDatafn>[0]["account"]
>;

export type DirectRequest = { endpoint: string; body: any };

type StoredRecord = Record<string, any>;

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
      | ((request: DirectRequest) => Response | Promise<Response> | undefined)
      | undefined,
    mutations: () =>
      requests
        .filter(({ endpoint }) => endpoint === "mutation")
        .map(({ body }) => body as any[])
  };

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
    );
    return { data, nextCursor: null };
  }

  function mutate(mutation: any) {
    const stored = records.get(mutation.id);
    if (mutation.operation === "insert" && stored) {
      return {
        ok: false,
        errors: [{ code: "CONFLICT", message: "Exists", path: "id" }]
      };
    }
    const next: StoredRecord = {
      ...stored,
      ...mutation.record,
      id: mutation.id
    };
    if (mutation.operation === "trash") next.trashedAt = 1;
    for (const target of mutation.relations?.propertyValues ?? []) {
      next.properties = { ...next.properties, [target.$ref]: target.value };
    }
    records.set(mutation.id, next);
    return { ok: true, errors: [], affectedIds: [mutation.id] };
  }

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const endpoint = String(input).split("/").pop() ?? "";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const request = { endpoint, body };
    requests.push(request);
    const answer = await server.intercept?.(request);
    if (answer) return answer;
    const run = (item: any) =>
      endpoint === "mutation" ? mutate(item) : select(item);
    const result = Array.isArray(body) ? body.map(run) : run(body);
    return Response.json({ ok: true, result });
  });
  return server;
}

/** Opens DataFn for an account on a device without offline storage. */
export function openDirectDatafn(userId = "user-one") {
  return initializeNucleumDatafn({
    product: BaseProduct.NUCLEUM,
    account: { dataMode: "CLOUD" as DatafnAccount["dataMode"], userId },
    dapId: "test-device",
    env: "test",
    isOfflinabilityEnabled: false
  });
}
