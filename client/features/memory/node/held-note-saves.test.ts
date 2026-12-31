import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import { Product } from "@nucleum/client/config/product.type";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn,
  initializeNucleumPublicLinkDatafn
} from "@nucleum/datafn/datafn.store";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { ActiveNodeStore, loadNoteBlocks } from "@nucleum/features/memory/node/node.store";
import {
  flushHeldSaves,
  findHeldPropertyValue,
  hasRefusedEdits,
  forgetRefusedEdits,
  heldSavesState,
  readWithHeldChanges,
  rememberStored,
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
  signInElsewhere,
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
  [noteId, blockId, "node:new"].forEach((id) => forgetRefusedEdits(id));
  toasts.reset();
  vi.restoreAllMocks();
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

/** {@link readDeviceStorage}, which needs real time to pass while the clock is stopped. */
async function readStorageOnFakeClock() {
  let onDevice: string | undefined;
  void readDeviceStorage().then((text) => (onDevice = text));
  await vi.waitFor(() => expect(onDevice).toBeDefined());
  return onDevice!;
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

  describe("when the session is valid again right after a refusal", () => {
    /** Refuses the next saves as without a session, while the session is already back. */
    function denyWithSession(times: number) {
      let left = times;
      direct.server.intercept = ({ endpoint }) => {
        if (endpoint !== "mutation" || left-- <= 0) return;
        const error = { code: "FORBIDDEN", message: "Authorization denied" };
        return Response.json({ ok: false, error }, { status: 403 });
      };
    }

    it("leaves a newer text that is there as it is", async () => {
      denyWithSession(1);
      hold(blockId, { body: "Held text" }).catch(() => undefined);
      Object.assign(stored(blockId)!, { body: "Newer text" });
      await pass(20_000);
      expect(stored(blockId)?.body).toBe("Newer text");
      expect(direct.server.mutations()).toHaveLength(1);
      expect(hasRefusedEdits([blockId])).toBe(true);
      expect(isAskedBeforeLeaving()).toBe(true);
    });

    it("saves what is typed on as well", async () => {
      denyWithSession(1);
      void hold(blockId, { body: "Held" });
      await pass(1_500);
      void hold(blockId, { body: "Held text" });
      await pass(20_000);
      expect(stored(blockId)?.body).toBe("Held text");
      expect(get(heldSavesState)).toBe("saved");
    });

    it("saves the text before the data closes", async () => {
      denyWithSession(1);
      void hold(blockId, { body: "Held text" });
      const closing = destroyNucleumDatafn();
      await pass(3_000);
      await closing;
      expect(stored(blockId)?.body).toBe("Held text");
    });

    it("takes a second refusal as final", async () => {
      denyWithSession(Number.POSITIVE_INFINITY);
      const refused = expect(hold(blockId, { body: "Held text" })).rejects.toThrow();
      await pass(20_000);
      await refused;
      expect(direct.server.mutations()).toHaveLength(2);
      expect(get(heldSavesState)).toBe("refused");
    });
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
    const displayed = waitForHeldEdits(() => [noteId, blockId]).then(() => (settled = true));
    await pass(0);
    expect(settled).toBe(false);
    expect(get(heldSavesState)).toBe("failing");
    direct.server.intercept = undefined;
    await pass(2_000);
    expect(direct.server.mutations()).toHaveLength(2);
    await Promise.all([older, displayed]);
    expect(stored(blockId)?.body).toBe("First edit");
  });

  it("waits for a change of a displayed block made while an earlier one is retried", async () => {
    direct.server.refuseForNow(1);
    void hold(blockId, { body: "First edit" });
    await pass(1_500);
    let settled = false;
    void waitForHeldEdits(() => [noteId, blockId]).then(() => (settled = true));
    direct.server.intercept = ({ endpoint, body }) =>
      endpoint === "mutation"
        ? Response.json({ ok: true, result: body.map(({ id }: { id: string }) =>
            id === noteId
              ? { ok: false, errors: [{ code: "INTERNAL", message: "Try again" }] }
              : { ok: true }
          ) })
        : undefined;
    void hold(noteId, { text: "Later edit" });
    await pass(5_000);
    expect(get(heldSavesState)).toBe("failing");
    expect(settled).toBe(false);
    direct.server.intercept = undefined;
    await pass(5_000);
    expect(settled).toBe(true);
    expect(stored(noteId)?.text).toBe("Later edit");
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
    expect(await readStorageOnFakeClock()).not.toContain("Unsaved");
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

  it("tries a refused save once more before the data closes", async () => {
    direct.server.refuseForNow(1);
    void type(text);
    await pass(1_500);
    expect(get(heldSavesState)).toBe("failing");
    await destroyNucleumDatafn();
    expect(stored(blockId)?.body).toBe(text);
  });

  it("saves text typed while the account closes once it is open again", async () => {
    let isTyped = false;
    const stop = datafn.subscribeClient(() => {
      if (isTyped || datafn.currentNamespace() === get(datafnRuntime)?.namespace) return;
      isTyped = true;
      void type("Typed while closing");
      flushHeldSaves();
    });
    await destroyNucleumDatafn();
    stop();
    await pass(0);
    expect(isTyped).toBe(true);
    expect(get(heldSavesState)).toBe("saving");
    expect(isAskedBeforeLeaving()).toBe(true);
    await openDirectDatafn();
    await pass(1_500);
    expect(stored(blockId)?.body).toBe("Typed while closing");
    expect(isAskedBeforeLeaving()).toBe(false);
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

it.each([
  ["is still retried", () => direct.server.refuseForNow()],
  ["was turned down for good", () => direct.server.refuseForGood()],
  ["got no answer yet", () => direct.server.holdNextSave(refuseOverRateLimit(5))]
])("leaves nothing of a text that %s to the next account", async (_name, refuseSaves) => {
  const release: unknown = refuseSaves();
  type("Private text").catch(() => undefined);
  holdProperty("Private text").catch(() => undefined);
  await pass(1_500);
  const closing = destroyNucleumDatafn();
  await pass(3_000);
  await closing;
  expect(isAskedBeforeLeaving()).toBe(true);
  expect(await readStorageOnFakeClock()).not.toContain("Private text");
  direct.server.requests.length = 0;
  direct.server.intercept = undefined;
  await openDirectDatafn("user-two");
  if (typeof release === "function") release();
  const opened = new ActiveNodeStore(noteId);
  await opened.init({ accessPoint: ResourceAccessPoint.CALENDAR });
  expect(opened.get()).toMatchObject({ text: "Old", children: [{ body: "Old" }] });
  expect(findHeldPropertyValue(noteId, "property:one")).toBeUndefined();
  await pass(60_000);
  expect(JSON.stringify(direct.server.requests)).not.toContain("Private text");
  expect(isAskedBeforeLeaving()).toBe(false);
  expect(await readStorageOnFakeClock()).not.toContain("Private text");
});

describe("an edit held while the tab was away from the server", () => {
  const signOutAndIn = {
    leave: async () => {
      direct.server.refuseForNow();
      await pass(1_500);
      await destroyNucleumDatafn();
    },
    comeBack: async () => {
      direct.server.intercept = undefined;
      await openDirectDatafn();
      await pass(10);
    }
  };
  const loseConnection = {
    leave: async () => {
      direct.server.goOffline();
      await pass(1_500);
    },
    comeBack: async () => {
      direct.server.intercept = undefined;
      await pass(60_000);
    }
  };
  const ways = [
    ["after signing out and in again", signOutAndIn],
    ["after the connection was gone", loseConnection]
  ] as const;

  const typeEverywhere = () => {
    type("Held text").catch(() => undefined);
    hold(noteId, { label: "Held title" }).catch(() => undefined);
    holdProperty("Held value").catch(() => undefined);
  };
  const changeElsewhere = (id: string, changes: object) =>
    direct.server.records.set(id, { ...stored(id), ...changes });
  const reopen = async () => {
    const opened = new ActiveNodeStore(noteId);
    await opened.init({ accessPoint: ResourceAccessPoint.CALENDAR });
    return opened.get();
  };
  /** What a property field on screen reports about its stored value. */
  beforeEach(() => rememberStored({ id: noteId, "property:one": undefined } as never));

  it.each(ways)("is saved %s when nothing else changed it", async (_name, { leave, comeBack }) => {
    typeEverywhere();
    await leave();
    expect(isAskedBeforeLeaving()).toBe(true);
    await comeBack();
    expect(stored(blockId)?.body).toBe("Held text");
    expect(stored(noteId)).toMatchObject({
      text: "Held text",
      label: "Held title",
      properties: { "property:one": "Held value" }
    });
    expect(isAskedBeforeLeaving()).toBe(false);
    expect(get(toasts)).toEqual([]);
  });

  it.each(ways)("leaves a newer text on the server and stays in sight %s", async (_name, { leave, comeBack }) => {
    const notice = vi.spyOn(toasts, "error");
    typeEverywhere();
    await leave();
    changeElsewhere(blockId, { body: "Newer text" });
    changeElsewhere(noteId, {
      text: "Newer text",
      label: "Newer title",
      properties: { "property:one": "Newer value" }
    });
    await comeBack();
    await pass(60_000);
    expect(stored(blockId)?.body).toBe("Newer text");
    expect(stored(noteId)).toMatchObject({
      text: "Newer text",
      label: "Newer title",
      properties: { "property:one": "Newer value" }
    });
    expect(await reopen()).toMatchObject({
      label: "Held title",
      children: [{ body: "Held text" }]
    });
    expect(findHeldPropertyValue(noteId, "property:one")?.value).toBe("Held value");
    expect(new Set(notice.mock.calls.flat())).toEqual(new Set(["Some changes could not be saved"]));
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it.each(ways)("still saves the other records %s", async (_name, { leave, comeBack }) => {
    typeEverywhere();
    await leave();
    changeElsewhere(noteId, { label: "Newer title" });
    await comeBack();
    expect(stored(noteId)).toMatchObject({
      label: "Newer title",
      properties: { "property:one": "Held value" }
    });
    expect(stored(blockId)?.body).toBe("Held text");
    expect((await reopen()).label).toBe("Held title");
    void hold(noteId, { label: "Typed after", text: "Typed after" });
    await pass(1_500);
    expect(stored(noteId)?.label).toBe("Typed after");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it.each(ways)("is saved %s over its own earlier text whose answer was lost", async (_name, { leave, comeBack }) => {
    direct.server.intercept = ({ endpoint, body }) => {
      if (endpoint !== "mutation") return undefined;
      body.forEach(({ id, record }: any) => changeElsewhere(id, record));
      throw new TypeError("Failed to fetch");
    };
    void type("First");
    await pass(1_500);
    void type("First and later");
    await leave();
    await comeBack();
    expect(stored(blockId)?.body).toBe("First and later");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("does not delete a block that got a newer text", async () => {
    direct.server.refuseForNow();
    node.deleteBlock(blockId).catch(() => undefined);
    await signOutAndIn.leave();
    changeElsewhere(blockId, { body: "Newer text" });
    await signOutAndIn.comeBack();
    expect(stored(blockId)?.trashedAt).toBeUndefined();
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it("keeps a title in sight that its editor waits for", async () => {
    direct.server.refuseForNow();
    const saved = expect(node.modify({ label: "Held title" })).rejects.toThrow();
    await signOutAndIn.leave();
    changeElsewhere(noteId, { label: "Newer title" });
    await signOutAndIn.comeBack();
    await saved;
    expect(stored(noteId)?.label).toBe("Newer title");
    expect(node.get().label).toBe("Held title");
    expect((await reopen()).label).toBe("Held title");
  });

  it("is not sent before the server's text could be read", async () => {
    typeEverywhere();
    await signOutAndIn.leave();
    changeElsewhere(blockId, { body: "Newer text" });
    await openDirectDatafn();
    direct.server.intercept = ({ endpoint }) =>
      endpoint === "query" ? refuseOverRateLimit(5) : undefined;
    direct.server.requests.length = 0;
    await pass(4_000);
    expect(direct.server.mutations()).toHaveLength(0);
    expect(failedNotice()).toHaveLength(1);
    direct.server.intercept = undefined;
    await pass(10_000);
    expect(stored(blockId)?.body).toBe("Newer text");
    expect(stored(noteId)?.label).toBe("Held title");
  });

  it("is compared with values the server returns in another order", async () => {
    const body = (text: string) => ({ type: "doc", text });
    changeElsewhere(blockId, { body: { text: "Old", type: "doc" } });
    await reopen();
    void hold(blockId, { body: body("First") });
    await pass(1_500);
    changeElsewhere(blockId, { body: { text: "First", type: "doc" } });
    void hold(blockId, { body: body("Later") });
    await signOutAndIn.leave();
    await signOutAndIn.comeBack();
    expect(stored(blockId)?.body).toEqual(body("Later"));
  });

  it("is saved for a block that was moved, though the server leaves its parent out", async () => {
    void hold(blockId, { body: "Moved and typed", mdParent: [noteId] });
    await loseConnection.leave();
    await loseConnection.comeBack();
    expect(stored(blockId)?.body).toBe("Moved and typed");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("does not replace a newer value that equals one the server refused for its rate limit", async () => {
    hold(blockId, { body: "A" }).catch(() => undefined);
    direct.server.refuseForNow();
    await pass(1_500);
    hold(blockId, { body: "A and B" }).catch(() => undefined);
    await signOutAndIn.leave();
    changeElsewhere(blockId, { body: "A" });
    await signOutAndIn.comeBack();
    await pass(60_000);
    expect(stored(blockId)?.body).toBe("A");
    expect(isAskedBeforeLeaving()).toBe(true);
  });
});

describe("comparing with the server after an interruption", () => {
  const change = (id: string, changes: object) =>
    direct.server.records.set(id, { ...stored(id), ...changes });
  const quietly = (save: Promise<unknown>) => void save.catch(() => undefined);
  const isComparison = ({ endpoint, body }: { endpoint: string; body: any }) =>
    endpoint === "query" && JSON.stringify(body).includes("propertyValues.*#");
  const comparisons = () => direct.server.requests.filter(isComparison);

  async function loseConnection() {
    direct.server.goOffline();
    await pass(1_500);
  }
  async function comeBack() {
    direct.server.intercept = undefined;
    await pass(60_000);
  }
  /** Comes back with the first comparison held until the returned call lets it go. */
  async function comeBackSlowly() {
    let release = () => {};
    const released = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
    direct.server.intercept = (request) => (isComparison(request) ? released : undefined);
    await pass(10_000);
    expect(comparisons().length).toBeGreaterThan(0);
    return async () => {
      release();
      await pass(10_000);
    };
  }

  it("leaves a newer text that is there when typing goes on during the comparison", async () => {
    quietly(hold(blockId, { body: "Held" }));
    await loseConnection();
    change(blockId, { body: "Newer" });
    const finish = await comeBackSlowly();
    quietly(hold(blockId, { body: "Held and more" }));
    await finish();
    expect(stored(blockId)?.body).toBe("Newer");
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it("leaves a newer text of another record typed during the outage", async () => {
    quietly(hold(noteId, { label: "Held title" }));
    await loseConnection();
    quietly(hold(blockId, { body: "Typed during the outage" }));
    change(blockId, { body: "Newer" });
    await comeBack();
    expect(stored(noteId)?.label).toBe("Held title");
    expect(stored(blockId)?.body).toBe("Newer");
  });

  it("saves what was typed during the outage and the comparison when nothing else changed", async () => {
    quietly(hold(noteId, { label: "Held title" }));
    await loseConnection();
    quietly(hold(blockId, { body: "Held" }));
    const finish = await comeBackSlowly();
    quietly(hold(blockId, { body: "Held and more" }));
    await finish();
    expect(stored(noteId)?.label).toBe("Held title");
    expect(stored(blockId)?.body).toBe("Held and more");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("ends once nothing waits, and does not start for a rate limit", async () => {
    direct.server.refuseForNow(2);
    void type("Refused twice");
    await pass(20_000);
    expect(stored(blockId)?.body).toBe("Refused twice");
    expect(comparisons()).toHaveLength(0);
    quietly(type("Held"));
    await loseConnection();
    await comeBack();
    expect(stored(blockId)?.body).toBe("Held");
    const before = comparisons().length;
    expect(before).toBeGreaterThan(0);
    void type("Typed after");
    await pass(1_500);
    await destroyNucleumDatafn();
    await openDirectDatafn();
    void type("Typed after signing in again");
    await pass(1_500);
    expect(stored(blockId)?.body).toBe("Typed after signing in again");
    expect(comparisons()).toHaveLength(before);
  });

  it("keeps a block in the note's order when its deletion is held back", async () => {
    quietly(hold(noteId, { mdChildOrder: [] }));
    quietly(node.deleteBlock(blockId));
    await loseConnection();
    change(blockId, { body: "Newer" });
    await comeBack();
    expect(stored(blockId)?.trashedAt).toBeUndefined();
    expect(stored(noteId)?.mdChildOrder).toEqual([blockId]);
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it("keeps it too when the order changes while the deletion is compared", async () => {
    quietly(node.deleteBlock(blockId));
    await loseConnection();
    change(blockId, { body: "Newer" });
    const finish = await comeBackSlowly();
    quietly(hold(noteId, { mdChildOrder: [] }));
    await finish();
    expect(stored(blockId)?.trashedAt).toBeUndefined();
    expect(stored(noteId)?.mdChildOrder).toEqual([blockId]);
  });

  it("deletes a block and takes it out of the order when nothing else changed", async () => {
    quietly(hold(noteId, { mdChildOrder: [] }));
    quietly(node.deleteBlock(blockId));
    await loseConnection();
    await comeBack();
    expect(stored(blockId)?.trashedAt).toBeDefined();
    expect(stored(noteId)?.mdChildOrder).toEqual([]);
    expect(isAskedBeforeLeaving()).toBe(false);
  });
});

describe("a public link opened in the same tab", () => {
  it.each([
    ["is still retried", () => direct.server.refuseForNow()],
    ["was turned down for good", () => direct.server.refuseForGood()]
  ])("shows nothing of a text that %s", async (_name, refuseSaves) => {
    refuseSaves();
    void node.createBlock("node:new", NodeType.SIMPLE_TEXT, { body: "Private text" }).catch(() => undefined);
    type("Private text").catch(() => undefined);
    holdProperty("Private text").catch(() => undefined);
    await pass(1_500);
    await initializeNucleumPublicLinkDatafn({ token: "test-token", region: "insouth" });
    direct.server.intercept = undefined;
    const shared = new ActiveNodeStore(noteId);
    await shared.init({ accessPoint: ResourceAccessPoint.CALENDAR });
    const blocks = await loadNoteBlocks([blockId, "node:new"], noteId);
    expect(blocks).toMatchObject([{ body: "Old" }]);
    expect(JSON.stringify([shared.get(), blocks])).not.toContain("Private text");
    expect(findHeldPropertyValue(noteId, "property:one")).toBeUndefined();
    await openDirectDatafn();
    expect(findHeldPropertyValue(noteId, "property:one")?.value).toBe("Private text");
  });

  it("shows nothing of a text confirmed while the public note is read", async () => {
    const release = direct.server.holdNextSave();
    type("Private text").catch(() => undefined);
    await pass(1_500);
    const opening = initializeNucleumPublicLinkDatafn({ token: "test-token", region: "insouth" });
    await pass(3_000);
    await opening;
    const reading = readWithHeldChanges(async (held) => {
      const older = { ...stored(blockId)!, id: blockId };
      release();
      await pass(10);
      return held.apply(older);
    });
    await pass(3_100);
    expect(await reading).toMatchObject({ body: "Old" });
  });

  it("takes its own edits at once, as before, and leaves the account's unsaved text alone", async () => {
    direct.server.refuseForNow();
    hold(noteId, { label: "Private title" }).catch(() => undefined);
    await pass(1_500);
    await initializeNucleumPublicLinkDatafn({ token: "test-token", region: "insouth" });
    direct.server.intercept = undefined;
    direct.server.requests.length = 0;
    void hold(blockId, { body: "Typed in the public note" });
    await pass(10);
    expect(stored(blockId)?.body).toBe("Typed in the public note");
    await pass(10_000);
    expect(direct.server.requests.every(({ account }) => account === null)).toBe(true);
    expect(JSON.stringify(direct.server.requests)).not.toContain("Private title");
    await openDirectDatafn();
    await pass(10_000);
    expect(stored(noteId)?.label).toBe("Private title");
  });

  it("does not take the newer text it shows for the one an edit is based on", async () => {
    direct.server.refuseForNow();
    type("Held text").catch(() => undefined);
    await pass(1_500);
    await initializeNucleumPublicLinkDatafn({ token: "test-token", region: "insouth" });
    direct.server.intercept = undefined;
    direct.server.records.set(blockId, { ...stored(blockId), body: "Newer text" });
    await loadNoteBlocks([blockId], noteId);
    rememberStored({ id: blockId, body: "Newer text" } as never);
    await openDirectDatafn();
    await pass(10_000);
    expect(stored(blockId)?.body).toBe("Newer text");
  });
});

describe("a credential that changes before the app switches accounts", () => {
  function signInAs(signedIn: string) {
    direct.server.intercept = ({ endpoint, account }) =>
      endpoint === "mutation" && account !== null && account !== signedIn
        ? refuse("ACCOUNT_MISMATCH")
        : undefined;
  }

  it("names the account the text was typed in, as every save does", async () => {
    void type("Private text");
    await pass(1_500);
    expect(direct.server.requests.at(-1)).toMatchObject({
      endpoint: "mutation",
      account: get(datafnRuntime)?.namespace
    });
    const record = { label: "Other" };
    await datafn.node.mutate({ operation: "merge", id: noteId, record } as never);
    expect(direct.server.requests.at(-1)?.account).toBe(get(datafnRuntime)?.namespace);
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

describe("another account signed in in another tab", () => {
  const first = "First account's text";
  const second = "Second account's text";
  let firstRecords: [string, Record<string, any>][];

  /** The other tab signs in to an account with its own note of the same day. */
  function switchToSecond() {
    signInElsewhere("user-two");
    direct.server.intercept = undefined;
    firstRecords = [...direct.server.records];
    direct.server.records.set(noteId, { ...stored(noteId), label: "Second title", text: second });
    direct.server.records.set(blockId, { ...stored(blockId), body: second });
  }

  function returnToFirst() {
    signInElsewhere("user-one");
    firstRecords.forEach(([id, record]) => direct.server.records.set(id, record));
  }

  async function openAgain() {
    const opened = new ActiveNodeStore(noteId);
    const opening = opened.init({ accessPoint: ResourceAccessPoint.CALENDAR });
    await pass(4_000);
    await opening;
    return JSON.stringify(opened.get());
  }

  const expectSecondUntouched = () => {
    expect(stored(blockId)?.body).toBe(second);
    expect(stored(noteId)).toMatchObject({ label: "Second title", text: second });
    expect(stored(noteId)?.properties).toBeUndefined();
  };

  it.each([
    ["not saved yet", () => direct.server.refuseForNow()],
    ["turned down for good", () => direct.server.refuseForGood()]
  ])("shows and sends nothing of a text %s, and has it again for the first", async (_name, refuseSaves) => {
    refuseSaves();
    type(first).catch(() => undefined);
    void Promise.resolve(holdProperty("First value")).catch(() => undefined);
    await pass(1_600);
    switchToSecond();
    const sent = direct.server.mutations().length;
    const shown = await openAgain();
    expect(shown).toContain(second);
    expect(shown).not.toContain(first);
    expect(findHeldPropertyValue(noteId, "property:one")).toBeUndefined();
    await pass(60_000);
    expect(direct.server.mutations()).toHaveLength(sent);
    expectSecondUntouched();
    expect(isAskedBeforeLeaving()).toBe(true);
    returnToFirst();
    expect(await openAgain()).toContain(first);
    expect(findHeldPropertyValue(noteId, "property:one")?.value).toBe("First value");
  });

  it("saves the waiting text once the first account is back", async () => {
    direct.server.refuseForNow();
    void type(first);
    await pass(1_600);
    switchToSecond();
    await openAgain();
    await pass(60_000);
    returnToFirst();
    await pass(120_000);
    expect(stored(blockId)?.body).toBe(first);
    expect(get(heldSavesState)).toBe("saved");
  });

  it("has the server refuse the one save that still goes out, and sends no second one", async () => {
    switchToSecond();
    void type(first);
    await pass(60_000);
    expect(direct.server.mutations()).toHaveLength(1);
    expect(direct.server.requests.find(({ endpoint }) => endpoint === "mutation")?.account).toBe(
      get(datafnRuntime)?.namespace
    );
    expectSecondUntouched();
    returnToFirst();
    await pass(120_000);
    expect(stored(blockId)?.body).toBe(first);
  });

  it("keeps showing the text while nobody answers who is signed in, but sends nothing", async () => {
    let isSilent = true;
    direct.server.intercept = ({ endpoint }) => {
      if (endpoint === "mutation" && isSilent) return refuse("SERVER_ERROR");
      if (endpoint === "session" && isSilent) throw new TypeError("Failed to fetch");
    };
    void type(first);
    await pass(1_600);
    const sent = direct.server.mutations().length;
    expect(await openAgain()).toContain(first);
    await pass(60_000);
    expect(direct.server.mutations()).toHaveLength(sent);
    isSilent = false;
    await pass(120_000);
    expect(stored(blockId)?.body).toBe(first);
  });

  describe("while the server has not said who is signed in", () => {
    let answerSession: () => void;

    /** Opens the note again and gives the answer much later; nothing may be shown before. */
    async function openBeforeAnswer(meanwhile = () => {}) {
      const answered = new Promise<undefined>((resolve) => (answerSession = () => resolve(undefined)));
      const refuseSaves = direct.server.intercept;
      direct.server.intercept = (request) =>
        request.endpoint === "session" ? answered : refuseSaves?.(request);
      const opened = new ActiveNodeStore(noteId);
      let isOpen = false;
      void opened.init({ accessPoint: ResourceAccessPoint.CALENDAR }).then(() => (isOpen = true));
      await pass(60_000);
      meanwhile();
      expect(isOpen).toBe(false);
      expect(JSON.stringify(opened.get() ?? null)).not.toContain(first);
      answerSession();
      await vi.waitFor(() => expect(isOpen).toBe(true));
      return JSON.stringify(opened.get());
    }

    it("shows nothing of the text, and the second account's note by itself after the answer", async () => {
      direct.server.refuseForNow();
      void type(first);
      await pass(1_600);
      switchToSecond();
      const shown = await openBeforeAnswer();
      expect(shown).toContain(second);
      expect(shown).not.toContain(first);
      await expect(hold(blockId, { body: `${second} goes on` })).rejects.toThrow();
      expectSecondUntouched();
    });

    it("shows the text by itself after the answer when its own account is signed in", async () => {
      direct.server.refuseForNow();
      void type(first);
      await pass(1_600);
      expect(await openBeforeAnswer()).toContain(first);
    });

    it("shows what was typed in another view of the note meanwhile", async () => {
      direct.server.refuseForNow();
      void type("Typed before");
      await pass(1_600);
      const shown = await openBeforeAnswer(() => void type("Typed meanwhile"));
      expect(shown).toContain("Typed meanwhile");
      expect(shown).not.toContain("Typed before");
    });

    it("opens the note while typing goes on in another one and every answer is slow", async () => {
      direct.server.records.set("node:other", { id: "node:other" });
      direct.server.refuseForNow();
      void type(first);
      await pass(1_600);
      const refuseSaves = direct.server.intercept;
      direct.server.intercept = (request) =>
        request.endpoint === "session"
          ? new Promise((resolve) => setTimeout(() => resolve(undefined), 4_000))
          : refuseSaves?.(request);
      const opened = new ActiveNodeStore(noteId);
      let isOpen = false;
      void opened.init({ accessPoint: ResourceAccessPoint.CALENDAR }).then(() => (isOpen = true));
      for (let second = 1; second <= 20; second++) {
        void hold("node:other", { body: `Typed ${second}` });
        await pass(1_000);
      }
      expect(isOpen).toBe(true);
      expect(JSON.stringify(opened.get())).toContain(first);
    });
  });

  it("does not take typing over the second account's text for the waiting edit", async () => {
    direct.server.refuseForNow();
    void type(first);
    await pass(1_600);
    switchToSecond();
    await openAgain();
    await expect(hold(blockId, { body: `${second} goes on` })).rejects.toThrow();
    returnToFirst();
    await pass(120_000);
    expect(stored(blockId)?.body).toBe(first);
    await openAgain();
    void hold(blockId, { body: "First goes on" });
    await pass(2_000);
    expect(stored(blockId)?.body).toBe("First goes on");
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

describe("what the server has not taken stays in sight", () => {
  const reopen = async (id = noteId) => {
    const opened = new ActiveNodeStore(id);
    await opened.init({ accessPoint: ResourceAccessPoint.CALENDAR });
    return opened.get();
  };

  it("shows text turned down for good when the note is opened again", async () => {
    direct.server.refuseForGood();
    type("Refused text").catch(() => undefined);
    holdProperty("Refused value").catch(() => undefined);
    await pass(1_500);
    expect((await reopen()).children).toMatchObject([{ body: "Refused text" }]);
    expect(findHeldPropertyValue(noteId, "property:one")?.value).toBe("Refused value");
    direct.server.intercept = undefined;
    void type("Taken text");
    void holdProperty("Taken value");
    await pass(1_500);
    expect((await reopen()).children).toMatchObject([{ body: "Taken text" }]);
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("opens another note while a save gets no answer", async () => {
    direct.server.records.set("node:other", { id: "node:other", label: "Other" });
    const release = direct.server.holdNextSave();
    void type("Stalled");
    await pass(1_500);
    const opened = vi.fn();
    void reopen("node:other").then(({ label }) => opened(label));
    await pass(3_100);
    expect(opened).toHaveBeenCalledWith("Other");
    release();
  });

  it("keeps asking about a refused title typed over one that was not saved either", async () => {
    direct.server.refuseForGood();
    hold(noteId, { label: "Typed in the note" }).catch(() => undefined);
    node.update((current) => ({ ...current, label: "Typed in the note" }));
    await expect(node.modify({ label: "Top bar" })).rejects.toThrow();
    expect(node.get().label).toBe("Top bar");
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it("holds text typed while the runtime is replaced, and asks", async () => {
    await destroyNucleumDatafn();
    void type("Typed meanwhile");
    expect(isAskedBeforeLeaving()).toBe(true);
    await openDirectDatafn();
    await pass(1_500);
    expect(stored(blockId)?.body).toBe("Typed meanwhile");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("asks about a refused deletion, but not about a block that is already gone", async () => {
    direct.server.refuseForGood(undefined, "NOT_FOUND");
    await node.deleteBlock(blockId);
    expect(isAskedBeforeLeaving()).toBe(false);
    direct.server.refuseForGood();
    await expect(node.deleteBlock(blockId)).rejects.toThrow();
    expect(hasRefusedEdits([blockId])).toBe(true);
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it("names the next account for its own note of the same day", async () => {
    const release = direct.server.holdNextSave();
    type("First account").catch(() => undefined);
    await pass(1_500);
    const closing = destroyNucleumDatafn();
    await pass(3_000);
    await closing;
    const next = await openDirectDatafn("user-two");
    void type("Second account");
    await pass(1_500);
    expect(direct.server.requests.at(-1)).toMatchObject({
      endpoint: "mutation",
      account: next.namespace
    });
    release();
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
