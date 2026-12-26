import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { Product } from "@nucleum/client/config/product.type";
import {
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { ActiveNodeStore } from "@nucleum/features/memory/node/node.store";
import {
  flushHeldSaves,
  heldSavesState,
  readWithHeldChanges
} from "@nucleum/features/memory/node/held-note-saves";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import {
  createDirectServer,
  openDirectDatafn,
  refuseOverRateLimit
} from "../../../../tests/fixtures/direct-datafn";

const noteId = "node:note";
const blockId = "node:block";
const text = "Thirty characters of a sentence";

let server: ReturnType<typeof createDirectServer>;
let node: ActiveNodeStore;

function store(id: string, value: Record<string, unknown>) {
  server.records.set(id, { id, createdAt: 1, updatedAt: 1, ...value });
}

/** Saves what the editor saves for a keystroke: the block and the note's text. */
function type(value: string) {
  const isDebounced = true;
  return Promise.all([
    node.updateBlock(blockId, { body: value }, { isDebounced, debounceKey: "body" }),
    node.updateBlock(noteId, { text: value }, { isDebounced, debounceKey: "text" })
  ]);
}

async function typeSlowly(value: string, pause: number) {
  for (let length = 1; length <= value.length; length++) {
    void type(value.slice(0, length));
    await vi.advanceTimersByTimeAsync(pause);
  }
}

function pass(ms: number) {
  return vi.advanceTimersByTimeAsync(ms);
}

function refuseSaves(times = Number.POSITIVE_INFINITY) {
  let left = times;
  server.intercept = ({ endpoint }) =>
    endpoint === "mutation" && left-- > 0 ? refuseOverRateLimit(5) : undefined;
}

function refuseWith(code: string, isRefused: (item: any) => boolean) {
  server.intercept = ({ endpoint, body }) =>
    endpoint === "mutation" && body.some(isRefused)
      ? Response.json(
          { ok: false, error: { code, message: "No" } },
          { status: 400 }
        )
      : undefined;
}

/** Holds the next request of an endpoint until the returned call lets it go. */
function holdNext(endpoint: string) {
  let release = () => {};
  const isReleased = new Promise<undefined>((resolve) => {
    release = () => resolve(undefined);
  });
  server.intercept = (request) => {
    if (request.endpoint !== endpoint) return undefined;
    server.intercept = undefined;
    return isReleased as Promise<never>;
  };
  return release;
}

/** Whether the browser would ask before the page closes. */
function isAskedBeforeLeaving() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Everything the page has stored on the device, as text. */
async function readDeviceStorage() {
  const stored: unknown[] = [{ ...localStorage }, { ...sessionStorage }];
  for (const { name } of await indexedDB.databases()) {
    const open = indexedDB.open(name!);
    await new Promise((resolve) => (open.onsuccess = resolve));
    const database = open.result;
    for (const store of database.objectStoreNames) {
      const read = database.transaction(store).objectStore(store).getAll();
      await new Promise((resolve) => (read.onsuccess = resolve));
      stored.push(read.result);
    }
    database.close();
  }
  return JSON.stringify(stored);
}

function failedNotice() {
  return get(toasts).filter(({ message }) => message?.includes("not saved yet"));
}

beforeEach(async () => {
  server = createDirectServer();
  await openDirectDatafn();
  store(noteId, {
    label: "Old title",
    text: "Old",
    contentType: NodeType.NODULAR_MARKDOWN,
    mdChildOrder: [blockId]
  });
  store(blockId, {
    body: "Old",
    contentType: NodeType.SIMPLE_TEXT,
    parent: noteId
  });
  node = new ActiveNodeStore(noteId);
  await node.init({ accessPoint: ResourceAccessPoint.CALENDAR });
  server.requests.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(async () => {
  server.intercept = undefined;
  await pass(60_000);
  vi.useRealTimers();
  await destroyNucleumDatafn();
  toasts.reset();
  vi.unstubAllGlobals();
});

describe("typing without offline storage", () => {
  it.each([100, 1_400])(
    "sends at most 3 saves for 30 characters typed %i ms apart, each with body and text",
    async (pause) => {
      await typeSlowly(text, pause);
      await pass(1_500);

      const saves = server.mutations();
      expect(saves.length).toBeLessThanOrEqual(3);
      for (const save of saves) {
        expect(save.map(({ id }) => id).sort()).toEqual([blockId, noteId]);
      }
      expect(server.records.get(blockId)?.body).toBe(text);
      expect(server.records.get(noteId)?.text).toBe(text);
    }
  );

  it.each([
    ["the field loses focus", () => document.body.dispatchEvent(new Event("focusout", { bubbles: true }))],
    ["the note or its route closes", () => flushHeldSaves()],
    [
      "the tab is hidden",
      () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      }
    ],
    ["the page closes", () => window.dispatchEvent(new Event("pagehide"))]
  ])("sends the held text at once when %s", async (_name, leave) => {
    void type(text);
    await pass(100);
    expect(server.mutations()).toHaveLength(0);

    leave();
    await pass(0);

    expect(server.mutations()).toHaveLength(1);
    expect(server.records.get(blockId)?.body).toBe(text);
    window.dispatchEvent(new Event("pageshow"));
    vi.restoreAllMocks();
  });

  it("holds and combines a title, a side note and a property too", async () => {
    const isDebounced = true;
    void node.modify({ label: "New" }, { isDebounced });
    void node.modify({ label: "New title" }, { isDebounced });
    void node.modify({ notes: "Side note" }, { isDebounced });
    const property = (value: string) =>
      node.updateProperty({ id: "property:one", value } as never);
    void property("a");
    void property("ab");
    await pass(1_500);

    expect(server.mutations()).toHaveLength(1);
    expect(server.records.get(noteId)).toMatchObject({
      label: "New title",
      notes: "Side note",
      properties: { "property:one": "ab" }
    });
  });

  it("sends a title confirmed with Enter at once", async () => {
    await node.modify({ label: "New title" });

    expect(server.records.get(noteId)?.label).toBe("New title");
  });
});

describe("saves refused over the rate limit", () => {
  it("keeps the text, shows the failure, and saves the latest text later", async () => {
    refuseSaves(2);
    let isSaved = false;
    void type("First").then(() => (isSaved = true));
    await pass(1_500);

    expect(get(heldSavesState)).toBe("failing");
    expect(failedNotice()).toHaveLength(1);

    void type("First and later");
    await pass(4_900);
    expect(server.mutations()).toHaveLength(1);
    await pass(100);
    expect(server.mutations()).toHaveLength(2);
    expect(failedNotice()).toHaveLength(1);
    expect(isSaved).toBe(false);

    await pass(5_000);
    expect(server.records.get(blockId)?.body).toBe("First and later");
    expect(server.records.get(noteId)?.text).toBe("First and later");
    expect(isSaved).toBe(true);
    expect(get(heldSavesState)).toBe("saved");
    expect(failedNotice()).toHaveLength(0);
    expect(server.mutations()).toHaveLength(3);
  });

  it("keeps an edit made while a refused save was under way", async () => {
    let refuse = () => {};
    server.intercept = ({ endpoint }) => {
      if (endpoint !== "mutation") return undefined;
      server.intercept = undefined;
      return new Promise<Response>((resolve) => {
        refuse = () => resolve(refuseOverRateLimit(5));
      });
    };
    void type("Earlier");
    await pass(1_500);
    void type("Later");
    refuse();
    await pass(5_000);

    expect(server.records.get(blockId)?.body).toBe("Later");
    expect(server.records.get(noteId)?.text).toBe("Later");
  });

  it("saves a title and a property once the server accepts them", async () => {
    refuseSaves(1);
    const title = node.modify({ label: "New title" });
    void node.updateProperty({ id: "property:one", value: "a" } as never);
    await pass(10_000);

    await title;
    expect(server.records.get(noteId)).toMatchObject({
      label: "New title",
      properties: { "property:one": "a" }
    });
  });

  it("creates a new block and keeps what was typed in it", async () => {
    refuseSaves(2);
    void node.createBlock("node:new", NodeType.SIMPLE_TEXT, { body: "" });
    await pass(10);
    void node.updateBlock("node:new", { body: "Typed" }, { isDebounced: true });
    void node.updateBlock(
      noteId,
      { mdChildOrder: [blockId, "node:new"] },
      { isDebounced: true }
    );
    await pass(20_000);

    expect(server.records.get("node:new")?.body).toBe("Typed");
    expect(server.records.get(noteId)?.mdChildOrder).toEqual([
      blockId,
      "node:new"
    ]);
  });

  it("finishes a new block whose first answer was lost", async () => {
    let isLost = false;
    server.intercept = ({ endpoint, body }) => {
      if (endpoint !== "mutation" || isLost) return undefined;
      isLost = true;
      store(body[0].id, body[0].record);
      throw new TypeError("Failed to fetch");
    };
    void node.createBlock("node:new", NodeType.SIMPLE_TEXT, { body: "" });
    await pass(10);
    void node.updateBlock("node:new", { body: "Typed" }, { isDebounced: true });
    await pass(20_000);

    expect(server.records.get("node:new")?.body).toBe("Typed");
    expect(get(heldSavesState)).toBe("saved");
  });

  it("saves the latest text in order when the page hides during a save", async () => {
    let answer = () => {};
    server.intercept = ({ endpoint, body }) => {
      if (endpoint !== "mutation") return undefined;
      server.intercept = undefined;
      return new Promise<Response>((resolve) => {
        answer = () => {
          server.records.set("node:new", body[0].record);
          resolve(Response.json({ ok: true, result: [{ ok: true }] }));
        };
      });
    };
    void node.createBlock("node:new", NodeType.SIMPLE_TEXT, { body: "" });
    await pass(10);
    void node.updateBlock("node:new", { body: "Typed" }, { isDebounced: true });
    window.dispatchEvent(new Event("pagehide"));
    await pass(10);
    expect(server.records.has("node:new")).toBe(false);
    answer();
    await pass(10);

    expect(server.records.get("node:new")?.body).toBe("Typed");
    expect(get(toasts)).toEqual([]);
    window.dispatchEvent(new Event("pageshow"));
  });

  it("shows the unsaved text when the note is opened again", async () => {
    refuseSaves();
    void node.createBlock("node:new", NodeType.SIMPLE_TEXT, { body: "New" });
    void node.updateBlock(
      noteId,
      { mdChildOrder: [blockId, "node:new"] },
      { isDebounced: true }
    );
    void type("Unsaved text");
    await pass(1_500);

    const reopened = new ActiveNodeStore(noteId);
    await reopened.init({ accessPoint: ResourceAccessPoint.CALENDAR });

    expect(reopened.get().text).toBe("Unsaved text");
    expect(reopened.get().children).toMatchObject([
      { id: blockId, body: "Unsaved text" },
      { id: "node:new", body: "New" }
    ]);
  });
});

describe("closing the page without offline storage", () => {
  it("asks while an edit is held, on its way or refused, and not once saved", async () => {
    expect(isAskedBeforeLeaving()).toBe(false);
    void type("Held");
    expect(isAskedBeforeLeaving()).toBe(true);

    const release = holdNext("mutation");
    await pass(1_500);
    expect(server.mutations()).toHaveLength(1);
    expect(isAskedBeforeLeaving()).toBe(true);
    release();
    await pass(0);
    expect(isAskedBeforeLeaving()).toBe(false);

    refuseSaves(1);
    void node.modify({ label: "Refused" }, { isDebounced: true });
    await pass(1_500);
    expect(get(heldSavesState)).toBe("failing");
    expect(isAskedBeforeLeaving()).toBe(true);
    await pass(5_000);
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("keeps no copy of an unsaved edit on the device", async () => {
    refuseSaves();
    void type("Unsaved body text");
    void node.modify({ label: "Unsaved title" }, { isDebounced: true });
    void node.updateProperty({ id: "property:one", value: "Unsaved value" } as never);
    await pass(1_500);
    window.dispatchEvent(new Event("pagehide"));
    await pass(10);
    window.dispatchEvent(new Event("pageshow"));

    let stored: string | undefined;
    void readDeviceStorage().then((text) => (stored = text));
    await vi.waitFor(() => expect(stored).toBeDefined());
    expect(stored).not.toContain("Unsaved");
  });
});

describe("reading a note while its edits are saved", () => {
  it.each([
    ["confirmed", "Newer"],
    ["still held", "Newer"]
  ])("shows the newer edit that is %s when the read ends", async (state, newer) => {
    refuseSaves(1);
    void type("Older");
    await pass(1_500);

    let endRead = () => {};
    const reading = readWithHeldChanges(async (held) => {
      const stored = { ...server.records.get(noteId)!, id: noteId, text: "Old" };
      await new Promise<void>((resolve) => (endRead = resolve));
      return held.apply(stored);
    });
    await pass(0);
    void type(newer);
    if (state === "confirmed") {
      await pass(5_000);
      expect(server.records.get(noteId)?.text).toBe(newer);
    }
    endRead();

    expect((await reading).text).toBe(newer);
  });
});

describe("saves the server turns down for good", () => {
  it("still saves other notes when one change is too large", async () => {
    refuseWith("DATAFN_PAYLOAD_TOO_LARGE", ({ record }) => record.body === "Huge");
    const huge = expect(
      node.updateBlock(blockId, { body: "Huge" }, { isDebounced: true })
    ).rejects.toThrow();
    for (const id of ["node:a", "node:b", "node:c"]) {
      void node.updateBlock(id, { body: id }, { isDebounced: true });
    }
    await pass(1_500);

    await huge;
    expect(server.records.get("node:c")?.body).toBe("node:c");
    expect(get(heldSavesState)).toBe("saved");
  });

  it("still saves other notes when one change keeps failing without a known reason", async () => {
    refuseWith("SOMETHING_NEW", ({ id }) => id === blockId);
    void node.updateBlock(blockId, { body: "Stuck" }, { isDebounced: true });
    void node.updateBlock("node:a", { body: "Kept" }, { isDebounced: true });
    await pass(4_000);

    expect(server.records.get("node:a")?.body).toBe("Kept");
    expect(get(heldSavesState)).toBe("failing");
    void node.updateBlock("node:b", { body: "Later" }, { isDebounced: true });
    await pass(4_000);
    expect(server.records.get("node:b")?.body).toBe("Later");

    server.intercept = undefined;
    await pass(60_000);
    expect(server.records.get(blockId)?.body).toBe("Stuck");
    expect(get(heldSavesState)).toBe("saved");
  });

  it("still saves the changes sent in the same request", async () => {
    server.intercept = ({ endpoint, body }) =>
      endpoint === "mutation" && body.some((item: any) => item.id === blockId)
        ? Response.json(
            { ok: false, error: { code: "FORBIDDEN", message: "No" } },
            { status: 403 }
          )
        : undefined;
    const body = node.updateBlock(
      blockId,
      { body: "Refused" },
      { isDebounced: true }
    );
    const refused = expect(body).rejects.toThrow();
    void node.updateBlock(noteId, { text: "Kept" }, { isDebounced: true });
    await pass(1_500);

    await refused;
    expect(server.records.get(noteId)?.text).toBe("Kept");
    expect(get(heldSavesState)).toBe("saved");
    expect(get(toasts).map(({ message }) => message)).toEqual([
      "Some changes could not be saved"
    ]);
  });

  it("puts a refused title back without undoing other edits", async () => {
    server.intercept = ({ endpoint, body }) =>
      endpoint === "mutation" && body[0].record.label
        ? Response.json(
            { ok: false, error: { code: "FORBIDDEN", message: "No" } },
            { status: 403 }
          )
        : undefined;
    const title = node.modify({ label: "Refused" });
    node.update((current) => ({ ...current, notes: "Typed meanwhile" }));

    await expect(title).rejects.toThrow();
    expect(node.get()).toMatchObject({
      label: "Old title",
      notes: "Typed meanwhile"
    });
  });
});

describe("closing the account", () => {
  it("sends held text before the data closes", async () => {
    void type(text);
    await destroyNucleumDatafn();

    expect(server.records.get(blockId)?.body).toBe(text);
  });

  it("never saves one account's text under the next", async () => {
    refuseSaves();
    const saves = type("Private text");
    const dropped = expect(saves).rejects.toThrow();
    await pass(1_500);
    await destroyNucleumDatafn();
    expect(failedNotice()).toHaveLength(0);

    server.intercept = undefined;
    server.requests.length = 0;
    await openDirectDatafn("user-two");
    await pass(120_000);

    await dropped;
    expect(server.mutations()).toHaveLength(0);
    expect(get(heldSavesState)).toBe("saved");
  });
});

describe("an account that closes during a save", () => {
  /** Signs out while a save is under way for longer than closing waits. */
  async function closeDuringSave() {
    await pass(1_500);
    expect(server.mutations()).toHaveLength(1);
    const closing = destroyNucleumDatafn();
    await pass(3_000);
    await closing;
  }

  it("shows no warning after sign-out when the save is refused late", async () => {
    let refuse = () => {};
    server.intercept = ({ endpoint }) =>
      endpoint === "mutation"
        ? new Promise<Response>((resolve) => {
            refuse = () => resolve(refuseOverRateLimit(5));
          })
        : undefined;
    void type("Private text").catch(() => undefined);
    await closeDuringSave();

    refuse();
    await pass(10);
    expect(failedNotice()).toHaveLength(0);

    server.intercept = undefined;
    await openDirectDatafn("user-two");
  });

  it("sends nothing more of a refused request to the next account", async () => {
    let refuse = () => {};
    server.intercept = ({ endpoint }) =>
      endpoint === "mutation"
        ? new Promise<Response>((resolve) => {
            refuse = () =>
              resolve(
                Response.json(
                  { ok: false, error: { code: "FORBIDDEN", message: "No" } },
                  { status: 403 }
                )
              );
          })
        : undefined;
    const dropped = expect(type("Private text")).rejects.toThrow();
    await closeDuringSave();
    server.intercept = undefined;
    await openDirectDatafn("user-two");
    server.requests.length = 0;

    refuse();
    await pass(60_000);
    await dropped;
    expect(server.mutations()).toHaveLength(0);
  });
});

describe("typing with offline storage", () => {
  it("leaves the change to DataFn", async () => {
    vi.useRealTimers();
    await initializeNucleumDatafn({
      product: Product.MEMOTRON,
      account: { dataMode: UserDataMode.LOCAL, userId: "local-user" },
      dapId: "test-device",
      env: `test-${crypto.randomUUID()}`
    });
    const local = new ActiveNodeStore(noteId);
    const result = await local.updateBlock(
      blockId,
      { body: "Typed" },
      { isDebounced: true, debounceKey: "body" }
    );

    expect(result).toMatchObject({ ok: true });
    expect(get(heldSavesState)).toBe("saved");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
});
