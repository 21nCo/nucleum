import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { Product } from "@nucleum/client/config/product.type";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { ActiveNodeStore } from "@nucleum/features/memory/node/node.store";
import {
  flushHeldSaves,
  forgetRefusedEdits,
  heldSavesState,
  readWithHeldChanges,
  waitForHeldEdits
} from "@nucleum/features/memory/node/held-note-saves";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import {
  hideTab,
  isAskedBeforeLeaving,
  openDirectDatafn,
  pass,
  refuse,
  refuseOverRateLimit,
  useDirectDatafn
} from "../../../../tests/fixtures/direct-datafn";

const noteId = "node:note";
const blockId = "node:block";
const text = "Thirty characters of a sentence";

let node: ActiveNodeStore;

const direct = useDirectDatafn(async ({ records }) => {
  const add = (id: string, value: object) =>
    records.set(id, { id, createdAt: 1, updatedAt: 1, ...value });
  add(noteId, {
    label: "Old title",
    text: "Old",
    contentType: NodeType.NODULAR_MARKDOWN,
    mdChildOrder: [blockId]
  });
  const contentType = NodeType.SIMPLE_TEXT;
  add(blockId, { body: "Old", contentType, parent: noteId });
  node = new ActiveNodeStore(noteId);
  await node.init({ accessPoint: ResourceAccessPoint.CALENDAR });
});

afterEach(() => {
  [noteId, blockId].forEach((id) => forgetRefusedEdits(id));
  toasts.reset();
});

const stored = (id: string) => direct.server.records.get(id);

const hold = (id: string, changes: object) =>
  node.updateBlock(id, changes, { isDebounced: true });

const holdProperty = (value: string) =>
  node.updateProperty({ id: "property:one", value } as never);

/** Saves what the editor saves for a keystroke: the block and the note's text. */
const type = (value: string) =>
  Promise.all([hold(blockId, { body: value }), hold(noteId, { text: value })]);

async function typeInNewBlock() {
  void node.createBlock("node:new", NodeType.SIMPLE_TEXT, { body: "" });
  await pass(10);
  void hold("node:new", { body: "Typed" });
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

describe("typing without offline storage", () => {
  it.each([100, 1_400])(
    "sends at most 3 saves for 30 characters typed %i ms apart, each with body and text",
    async (pause) => {
      for (let length = 1; length <= text.length; length++) {
        void type(text.slice(0, length));
        await pass(pause);
      }
      await pass(1_500);
      const saves = direct.server.mutations();
      expect(saves.length).toBeLessThanOrEqual(3);
      for (const save of saves) {
        expect(save.map(({ id }) => id).sort()).toEqual([blockId, noteId]);
      }
      expect(stored(blockId)?.body).toBe(text);
      expect(stored(noteId)?.text).toBe(text);
    }
  );

  it.each([
    ["the field loses focus", () => document.body.dispatchEvent(new Event("focusout", { bubbles: true }))],
    ["the note or its route closes", () => flushHeldSaves()],
    ["the tab is hidden", hideTab],
    ["the page closes", () => window.dispatchEvent(new Event("pagehide"))]
  ])("sends the held text at once when %s", async (_name, leave) => {
    void type(text);
    await pass(100);
    expect(direct.server.mutations()).toHaveLength(0);

    leave();
    await pass(0);
    expect(direct.server.mutations()).toHaveLength(1);
    expect(stored(blockId)?.body).toBe(text);
    window.dispatchEvent(new Event("pageshow"));
    vi.restoreAllMocks();
  });

  it("holds, combines and retries a title, a side note and a property too", async () => {
    const isDebounced = true;
    direct.server.refuseForNow(1);
    void node.modify({ label: "New" }, { isDebounced });
    void node.modify({ label: "New title" }, { isDebounced });
    void node.modify({ notes: "Side note" }, { isDebounced });
    void holdProperty("a");
    void holdProperty("ab");
    await pass(1_500);
    expect(direct.server.mutations()).toHaveLength(1);
    await pass(5_000);
    expect(direct.server.mutations()).toHaveLength(2);
    expect(stored(noteId)).toMatchObject({
      label: "New title",
      notes: "Side note",
      properties: { "property:one": "ab" }
    });
  });
});

describe("saves refused over the rate limit", () => {
  it("replays a refused edit when the session was already restored in another tab", async () => {
    let denied = false;
    direct.server.intercept = ({ endpoint }) => {
      if (endpoint === "session")
        return Response.json({
          ok: true, requestId: "test-request", data: { session: { id: "test-session" } }
        });
      if (endpoint !== "mutation" || denied) return;
      denied = true;
      return Response.json({ ok: false, error: { code: "FORBIDDEN", message: "Authorization denied" } }, { status: 403 });
    };
    const saved = hold(noteId, { label: "Kept title" });
    await pass(1_500);
    expect(direct.server.mutations()).toHaveLength(2);
    await saved;
    expect(stored(noteId)?.label).toBe("Kept title");
  });

  it("waits for a retrying block after the parent text has already saved", async () => {
    direct.server.intercept = ({ endpoint }) => endpoint === "mutation"
      ? Response.json({ ok: true, result: [
        { ok: false, errors: [{ code: "INTERNAL", message: "Try again" }] },
        { ok: true }
      ] })
      : undefined;
    const older = hold(blockId, { body: "First edit" });
    const newer = hold(noteId, { text: "Later edit" });
    await pass(1_500);
    await newer;
    let settled = false;
    const displayed = waitForHeldEdits([noteId, blockId]).then(() => (settled = true));
    await pass(0);
    expect(settled).toBe(false);
    expect(get(heldSavesState)).toBe("failing");
    direct.server.intercept = undefined;
    await pass(2_000);
    expect(direct.server.mutations()).toHaveLength(2);
    await Promise.all([older, displayed]);
    expect(stored(blockId)?.body).toBe("First edit");
  });

  it.each([
    [401, "Authenticated session is required"],
    [403, "Authorization denied"]
  ])("keeps edits until the session returns after a %i refusal", async (status, message) => {
    direct.server.intercept = ({ endpoint }) => {
      if (endpoint === "session") return Response.json({ session: null });
      if (endpoint !== "mutation") return undefined;
      return Response.json({ ok: false, error: { code: "FORBIDDEN", message } }, { status });
    };
    const saved = type("Kept across session expiry");
    await pass(1_500);
    expect(get(heldSavesState)).toBe("failing");
    expect(stored(blockId)?.body).toBe("Old");
    direct.server.intercept = undefined;
    await pass(5_000);
    await saved;
    expect(stored(blockId)?.body).toBe("Kept across session expiry");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("keeps the text, shows the failure, and saves the latest text later", async () => {
    direct.server.refuseForNow(2);
    let isSaved = false;
    void type("First").then(() => (isSaved = true));
    await pass(1_500);
    expect(get(heldSavesState)).toBe("failing");
    expect(failedNotice()).toHaveLength(1);
    void type("First and later");
    await pass(4_900);
    expect(direct.server.mutations()).toHaveLength(1);
    await pass(100);
    expect(direct.server.mutations()).toHaveLength(2);
    expect(failedNotice()).toHaveLength(1);
    expect(isSaved).toBe(false);
    await pass(5_000);
    expect(stored(blockId)?.body).toBe("First and later");
    expect(stored(noteId)?.text).toBe("First and later");
    expect(isSaved).toBe(true);
    expect(get(heldSavesState)).toBe("saved");
    expect(failedNotice()).toHaveLength(0);
    expect(direct.server.mutations()).toHaveLength(3);
  });

  it("keeps an edit made while a refused save was under way", async () => {
    const release = direct.server.holdNextSave(refuseOverRateLimit(5));
    void type("Earlier");
    await pass(1_500);
    void type("Later");
    release();
    await pass(5_000);
    expect(stored(blockId)?.body).toBe("Later");
    expect(stored(noteId)?.text).toBe("Later");
  });

  it("finishes a new block whose first answer was lost", async () => {
    let isLost = false;
    direct.server.intercept = ({ endpoint, body }) => {
      if (endpoint !== "mutation" || isLost) return undefined;
      isLost = true;
      direct.server.records.set(body[0].id, body[0].record);
      throw new TypeError("Failed to fetch");
    };
    await typeInNewBlock();
    await pass(20_000);
    expect(stored("node:new")?.body).toBe("Typed");
    expect(get(heldSavesState)).toBe("saved");
  });

  it("saves the latest text in order when the page hides during a save", async () => {
    const answer = direct.server.holdNextSave();
    await typeInNewBlock();
    window.dispatchEvent(new Event("pagehide"));
    await pass(10);
    expect(direct.server.records.has("node:new")).toBe(false);
    answer();
    await pass(10);
    expect(stored("node:new")?.body).toBe("Typed");
    expect(get(toasts)).toEqual([]);
    window.dispatchEvent(new Event("pageshow"));
  });

  it("shows the unsaved text and a new block when the note is opened again, and saves both", async () => {
    direct.server.refuseForNow();
    await typeInNewBlock();
    void hold(noteId, { mdChildOrder: [blockId, "node:new"] });
    void type("Unsaved text");
    await pass(1_500);
    const reopened = new ActiveNodeStore(noteId);
    await reopened.init({ accessPoint: ResourceAccessPoint.CALENDAR });
    expect(reopened.get().text).toBe("Unsaved text");
    expect(reopened.get().children).toMatchObject([
      { id: blockId, body: "Unsaved text" },
      { id: "node:new", body: "Typed" }
    ]);
    direct.server.intercept = undefined;
    await pass(20_000);
    expect(stored("node:new")?.body).toBe("Typed");
    expect(stored(noteId)?.mdChildOrder).toEqual([blockId, "node:new"]);
  });
});

describe("closing the page without offline storage", () => {
  it("asks while an edit is held, on its way or refused, and not once saved", async () => {
    expect(isAskedBeforeLeaving()).toBe(false);
    void type("Held");
    expect(isAskedBeforeLeaving()).toBe(true);
    const release = direct.server.holdNextSave();
    await pass(1_500);
    expect(direct.server.mutations()).toHaveLength(1);
    expect(isAskedBeforeLeaving()).toBe(true);
    release();
    await pass(0);
    expect(isAskedBeforeLeaving()).toBe(false);
    direct.server.refuseForNow(1);
    void node.modify({ label: "Refused" }, { isDebounced: true });
    await pass(1_500);
    expect(get(heldSavesState)).toBe("failing");
    expect(isAskedBeforeLeaving()).toBe(true);
    await pass(5_000);
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("keeps no copy of an unsaved edit on the device", async () => {
    direct.server.refuseForNow();
    void type("Unsaved body text");
    void node.modify({ label: "Unsaved title" }, { isDebounced: true });
    void holdProperty("Unsaved value");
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
  it.each(["confirmed", "still held"])("shows the newer edit that is %s when the read ends", async (state) => {
    const newer = "Newer";
    direct.server.refuseForNow(1);
    void type("Older");
    await pass(1_500);
    let endRead = () => {};
    const reading = readWithHeldChanges(async (held) => {
      const older = { ...stored(noteId)!, id: noteId, text: "Old" };
      await new Promise<void>((resolve) => (endRead = resolve));
      return held.apply(older);
    });
    await pass(0);
    void type(newer);
    if (state === "confirmed") {
      await pass(5_000);
      expect(stored(noteId)?.text).toBe(newer);
    }
    endRead();
    expect((await reading).text).toBe(newer);
  });
});

describe("saves the server turns down for good", () => {
  it.each(["FORBIDDEN", "DATAFN_PAYLOAD_TOO_LARGE"])(
    "still saves the other changes of a request with one refused as %s",
    async (code) => {
      direct.server.refuseForGood(({ id }) => id === blockId, code);
      const refused = expect(hold(blockId, { body: "No" })).rejects.toThrow();
      const others = [noteId, "node:a", "node:b"];
      others.forEach((id) => void hold(id, { text: "Kept" }));
      await pass(1_500);
      await refused;
      others.forEach((id) => expect(stored(id)?.text).toBe("Kept"));
      expect(get(heldSavesState)).toBe("refused");
      expect(get(toasts).map(({ message }) => message)).toEqual([
        "Some changes could not be saved"
      ]);
    }
  );

  it("still saves other notes when one change keeps failing without a known reason", async () => {
    direct.server.refuseForGood(({ id }) => id === blockId, "SOMETHING_NEW");
    void hold(blockId, { body: "Stuck" });
    void hold("node:a", { body: "Kept" });
    await pass(4_000);
    expect(stored("node:a")?.body).toBe("Kept");
    expect(get(heldSavesState)).toBe("failing");
    void hold("node:b", { body: "Later" });
    await pass(4_000);
    expect(stored("node:b")?.body).toBe("Later");
    direct.server.intercept = undefined;
    await pass(60_000);
    expect(stored(blockId)?.body).toBe("Stuck");
    expect(get(heldSavesState)).toBe("saved");
  });

  it("puts a refused title back without undoing other edits", async () => {
    direct.server.refuseForGood();
    const title = node.modify({ label: "Refused" });
    node.update((current) => ({ ...current, notes: "Typed meanwhile" }));
    await expect(title).rejects.toThrow();
    const kept = { label: "Old title", notes: "Typed meanwhile" };
    expect(node.get()).toMatchObject(kept);
    expect(isAskedBeforeLeaving()).toBe(false);
  });
});

describe("an edit turned down for good that is still on screen", () => {
  it("keeps the whole side note typed and asks before the page closes", async () => {
    direct.server.refuseForGood();
    for (const notes of ["S", "Si", "Side note"]) {
      node.modify({ notes }, { isDebounced: true }).catch(() => undefined);
      await pass(100);
    }
    await pass(1_500);
    expect(node.get().notes).toBe("Side note");
    expect(get(heldSavesState)).toBe("refused");
    expect(isAskedBeforeLeaving()).toBe(true);
    direct.server.intercept = undefined;
    await node.modify({ notes: "Side" });
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("asks until the same field is confirmed, not another one", async () => {
    direct.server.refuseForGood();
    node.updateBlock(blockId, { body: "Refused" }).catch(() => undefined);
    holdProperty("Refused").catch(() => undefined);
    await pass(1_500);
    direct.server.intercept = undefined;
    await node.updateBlock(blockId, { label: "Other field" });
    await node.updateBlock(blockId, { body: "Shorter" });
    expect(isAskedBeforeLeaving()).toBe(true);
    void holdProperty("Ok");
    await pass(1_500);
    expect(isAskedBeforeLeaving()).toBe(false);
    expect(get(heldSavesState)).toBe("saved");
  });

  it("does not ask once its block is deleted", async () => {
    direct.server.refuseForGood();
    const refused = node.updateBlock(blockId, { body: "Refused" });
    await expect(refused).rejects.toThrow();
    expect(isAskedBeforeLeaving()).toBe(true);
    direct.server.intercept = undefined;
    await node.deleteBlock(blockId);
    expect(isAskedBeforeLeaving()).toBe(false);
  });
});

describe("closing the account", () => {
  it("sends held text before the data closes", async () => {
    void type(text);
    await destroyNucleumDatafn();
    expect(stored(blockId)?.body).toBe(text);
  });

  it("never saves one account's text under the next", async () => {
    direct.server.refuseForNow();
    const dropped = expect(type("Private text")).rejects.toThrow();
    await pass(1_500);
    await destroyNucleumDatafn();
    expect(failedNotice()).toHaveLength(0);
    direct.server.intercept = undefined;
    direct.server.requests.length = 0;
    await openDirectDatafn("user-two");
    await pass(120_000);
    await dropped;
    expect(direct.server.mutations()).toHaveLength(0);
    expect(get(heldSavesState)).toBe("saved");
  });
});

describe("a credential that changes before the app switches accounts", () => {
  function signInAs(signedIn: string) {
    direct.server.intercept = ({ endpoint, account }) =>
      endpoint === "mutation" && account !== null && account !== signedIn
        ? refuse("ACCOUNT_MISMATCH")
        : undefined;
  }

  it("names the account the text was typed in, and only on held saves", async () => {
    void type("Private text");
    await pass(1_500);
    expect(direct.server.requests.at(-1)).toMatchObject({
      endpoint: "mutation",
      account: get(datafnRuntime)?.namespace
    });
    const record = { label: "Other" };
    await datafn.node.mutate({ operation: "merge", id: noteId, record } as never);
    expect(direct.server.requests.at(-1)?.account).toBeNull();
  });

  it("never stores the text under the next account, and saves it if the first returns", async () => {
    const first = get(datafnRuntime)!.namespace;
    signInAs("user:user-two");
    void type("Private text");
    await pass(1_500);
    await pass(10_000);
    expect(direct.server.mutations().length).toBeGreaterThan(1);
    expect(direct.server.mutations().every((save) => save.length === 2)).toBe(true);
    expect(stored(blockId)?.body).toBe("Old");
    expect(isAskedBeforeLeaving()).toBe(true);
    signInAs(first);
    await pass(60_000);
    expect(stored(blockId)?.body).toBe("Private text");
    expect(get(heldSavesState)).toBe("saved");
  });
});

describe("an account that closes during a save", () => {
  async function closeDuringSave() {
    await pass(1_500);
    expect(direct.server.mutations()).toHaveLength(1);
    const closing = destroyNucleumDatafn();
    await pass(3_000);
    await closing;
  }

  it("shows no warning after sign-out when the save is refused late", async () => {
    const release = direct.server.holdNextSave(refuseOverRateLimit(5));
    void type("Private text").catch(() => undefined);
    await closeDuringSave();
    release();
    await pass(10);
    expect(failedNotice()).toHaveLength(0);
    await openDirectDatafn("user-two");
  });

  it("sends nothing more of a refused request to the next account", async () => {
    const release = direct.server.holdNextSave(refuse());
    const dropped = expect(type("Private text")).rejects.toThrow();
    await closeDuringSave();
    await openDirectDatafn("user-two");
    direct.server.requests.length = 0;
    release();
    await pass(60_000);
    await dropped;
    expect(direct.server.mutations()).toHaveLength(0);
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
    const change = { body: "Typed" };
    const typing = { isDebounced: true, debounceKey: "body" };
    expect(await local.updateBlock(blockId, change, typing)).toMatchObject({
      ok: true
    });
    expect(get(heldSavesState)).toBe("saved");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
});
