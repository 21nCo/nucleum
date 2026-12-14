import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { configureOverlayHost } from "@nucleum/shell/overlays/modal.store";
import type { IActiveSessionStore, IFocusItemsStore } from "./session.type";

let stores: typeof import("./session.store");

beforeEach(async () => {
  configureCommandHost({
    resolveAction: () => null,
    runAction: vi.fn(),
    runResourceAction: vi.fn()
  });
  configureOverlayHost({
    onDismiss: vi.fn(),
    openFullscreen: vi.fn(),
    closeFullscreen: vi.fn(),
    resolvePlayer: () => undefined
  });
  vi.stubGlobal("Notification", { permission: "granted" });
  stores = await import("./session.store");
  await initializeNucleumDatafn({
    product: Product.POINTRON,
    account: { dataMode: UserDataMode.LOCAL },
    dapId: "test-focus-item-binding",
    env: "test"
  });
});

afterEach(async () => {
  stores?.activeSession.shallowReset();
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

async function readRunningSessionId() {
  const snapshot = await datafn.kv.get<IActiveSessionStore>(
    Resource.pointSessionSnapshotv2
  );
  expect(snapshot).toMatchObject({ isSessionRunning: true });
  if (!snapshot?.currentSessionId) throw new Error("No saved running session ID");
  return snapshot.currentSessionId;
}

function readItems() {
  return datafn.kv.get<IFocusItemsStore>(Resource.sessionFocusItems);
}

async function expectSavedItems(sessionId: string | null, ids: string[]) {
  await expect.poll(readItems).toMatchObject({
    sessionId,
    items: ids.map((id) => expect.objectContaining({ id }))
  });
}

describe("persisting focus item ownership", () => {
  it("binds the staged list at start, carries ownership through item edits, and rebinds on restart", async () => {
    const { activeSession, focusItemsStore } = stores;
    const first = "objective:first";
    const second = "objective:second";
    const third = "task:third";
    await focusItemsStore.addObjective(first);
    await focusItemsStore.addObjective(second);

    await activeSession.startSession();

    const firstSession = await readRunningSessionId();
    await expectSavedItems(firstSession, [first, second]);
    await focusItemsStore.addTask(third);
    await expectSavedItems(firstSession, [first, second, third]);
    await focusItemsStore.removeFocusItem(second);
    await expectSavedItems(firstSession, [first, third]);
    expect(await readItems()).toMatchObject({ removedItems: [{ id: second }] });
    await focusItemsStore.rearrangeFocusItems(third, first);
    await expectSavedItems(firstSession, [third, first]);

    await activeSession.close();
    await expectSavedItems(null, []);
    await focusItemsStore.addObjective(second);
    await activeSession.startSession();

    const nextSession = await readRunningSessionId();
    expect(nextSession).not.toBe(firstSession);
    await expectSavedItems(nextSession, [second]);
  });
});
