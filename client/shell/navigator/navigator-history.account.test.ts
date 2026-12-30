import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import {
  datafn,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { navigatorHistory } from "@nucleum/shell/navigator/navigator-history.store";

const HEADER = "x-nucleum-account";
const LIST_ID = `kv:${Resource.navigatorHistory}`;

type Sent = { path: string; body: { id?: string }; account: string | null };

let sent: Sent[] = [];
let refusal: { code: string; message: string } | undefined;

const listSaves = () =>
  sent.filter(({ path, body }) => path === "/mutation" && body.id === LIST_ID);

function connect(userId: string) {
  return initializeNucleumDatafn({
    product: Product.NUCLEUM,
    account: { dataMode: UserDataMode.CLOUD, userId },
    dapId: "page-list-device",
    env: "test",
    isOfflinabilityEnabled: false
  });
}

beforeEach(() => {
  sent = [];
  refusal = undefined;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.replace(/^.*\/datafn/, "");
    const body = await request.json();
    sent.push({ path, body, account: request.headers.get(HEADER) });
    if (path !== "/mutation") {
      return Response.json({ ok: true, result: { data: [], nextCursor: null } });
    }
    if (refusal && body.id === LIST_ID) {
      const error = { ...refusal, details: { path: "$" } };
      return Response.json({ ok: false, error }, { status: 403 });
    }
    const { mutationId, id } = body;
    return Response.json({
      ok: true,
      result: { ok: true, mutationId, affectedIds: [id], deduped: false }
    });
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a save of the page list", () => {
  it("carries the account of its connection on writes", async () => {
    await connect("first");
    await datafn.kv.set(Resource.navigatorHistory, { version: 1, entries: {} });
    await datafn.kv.set(Resource.accessTrails, { note: LIST_ID });
    await datafn.kv.get(Resource.navigatorHistory);
    await datafn.table("node").mutate({
      operation: "insert",
      id: "node:1",
      record: { label: LIST_ID, contentType: "SIMPLE_TEXT" }
    });

    expect(listSaves().map(({ account }) => account)).toEqual(["user:first"]);
    const others = sent.filter(({ body }) => body.id !== LIST_ID);
    expect(others.map(({ body }) => body.id)).toEqual(
      expect.arrayContaining([`kv:${Resource.accessTrails}`, "node:1"])
    );
    expect(
      others.filter(({ path, account }) => account !== (path === "/mutation" ? "user:first" : null))
    ).toEqual([]);

    await connect("user:second");
    await datafn.kv.set(Resource.navigatorHistory, { version: 1, entries: {} });
    expect(listSaves().at(-1)?.account).toBe("user:second");
  });

  it.each([
    { code: "ACCOUNT_MISMATCH", logged: 0 },
    { code: "FORBIDDEN", logged: 2 }
  ])("is tried again after the answer $code", async ({ code, logged }) => {
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const user = `keeps-${code}`;
    await connect(user);
    navigatorHistory.get();
    vi.useFakeTimers();
    refusal = { code, message: "Refused" };
    navigatorHistory.recordPage(`calendar/${code}`);

    await vi.advanceTimersByTimeAsync(1500);
    expect(listSaves()).toHaveLength(1);
    expect(errorLog).toHaveBeenCalledTimes(logged);
    expect(get(navigatorHistory).entries).toHaveProperty([`calendar/${code}`]);
    expect(JSON.stringify({ ...localStorage })).not.toContain("calendar");
    expect(document.body.textContent).toBe("");

    refusal = undefined;
    await vi.advanceTimersByTimeAsync(2000);
    expect(listSaves()).toHaveLength(2);
    expect(JSON.stringify(listSaves()[1].body)).toContain(`calendar/${code}`);
  });

  it("carries the account of the next connection", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    await connect("waits");
    navigatorHistory.get();
    vi.useFakeTimers();
    refusal = { code: "ACCOUNT_MISMATCH", message: "Refused" };
    navigatorHistory.recordPage("calendar/waits");
    await vi.advanceTimersByTimeAsync(1500);
    expect(listSaves()).toHaveLength(1);

    refusal = undefined;
    vi.useRealTimers();
    await connect("next");
    vi.useFakeTimers();
    navigatorHistory.recordPage("calendar/next");
    await vi.advanceTimersByTimeAsync(70_000);

    const saves = listSaves().slice(1);
    expect(saves.map(({ account }) => account)).toEqual(["user:next"]);
    expect(JSON.stringify(saves)).toContain("calendar/next");
    expect(JSON.stringify(saves)).not.toContain("calendar/waits");
  });
});
