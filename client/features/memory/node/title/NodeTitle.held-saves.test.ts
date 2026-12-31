import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import context from "@nucleum/client/runtime/context.store";
import {
  datafnRuntime,
  destroyNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import ContextZoneEditableTitle, {
  type EditableTitleStore
} from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import {
  hideTab,
  isAskedBeforeLeaving,
  openDirectDatafn,
  pass,
  refuse,
  useDirectDatafn
} from "../../../../../tests/fixtures/direct-datafn";

vi.mock(
  "@nucleum/features/memory/node/floatingBar/CollectionsLane.svelte",
  () => ({ default: () => {} })
);
vi.mock("@21n/ui/elements/keyboardToolbar/KeyboardToolbar.svelte", () => ({
  default: (anchor: Node, props: { children?: (anchor: Node) => void }) =>
    props.children?.(anchor)
}));

import { ActiveNodeStore, resolveNodeContextMenu } from "@nucleum/features/memory/node/node.store";
import MediaNodeCwTitlePanel from "@nucleum/features/memory/node/MediaNodeCwTitlePanel.svelte";
import NodeDefaultRightPane from "@nucleum/features/memory/node/rightPanel/NodeDefaultRightPane.svelte";

const noteId = "node:image";

const test = useDirectDatafn();
let node: ActiveNodeStore;

const savedTitle = () => test.server.records.get(noteId)?.label;

async function open(label?: string) {
  const contentType = NodeType.IMAGE;
  test.server.records.set(noteId, { id: noteId, label, contentType });
  node = new ActiveNodeStore(noteId);
  await node.init({ accessPoint: ResourceAccessPoint.SELF });
  node.toggleEditMode(true);
  test.server.requests.length = 0;
}

async function openPanel(label?: string, isTouchDevice = false) {
  context.update((current) => ({ ...current, isTouchDevice }));
  await open(label);
  render(MediaNodeCwTitlePanel, { props: { node } });
}

const pageField = 'input[placeholder="Enter title"]';
const toolbarField = "input:not([placeholder])";

async function type(text: string, field = pageField) {
  await pass(10);
  const input = document.querySelector<HTMLInputElement>(field)!;
  input.focus();
  for (let length = 1; length <= text.length; length++) {
    await fireEvent.input(input, { target: { value: text.slice(0, length) } });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  context.update((current) => ({ ...current, isTouchDevice: false }));
});

describe("a title field without offline storage", () => {
  it("closes a refused Overview title when cancelled and clears its leave warning", async () => {
    await open("Old title");
    node.update((current) => ({ ...current, createdAt: new Date(0), contentType: NodeType.NODULAR_MARKDOWN }));
    render(NodeDefaultRightPane, { props: { node } });
    test.server.refuseForGood();
    await type("Refused title");
    const input = document.querySelector<HTMLInputElement>(pageField)!;
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.keyUp(input, { key: "Enter" });
    await pass(0);
    expect(document.querySelector<HTMLInputElement>(pageField)?.value).toBe("Refused title");
    expect(isAskedBeforeLeaving()).toBe(true);

    await fireEvent.click(document.querySelector('button[aria-label="Cancel"]')!);
    await pass(5_000);
    expect(document.querySelector(pageField)).toBeNull();
    expect(node.get().label).toBe("Old title");
    expect(savedTitle()).toBe("Old title");
    expect(isAskedBeforeLeaving()).toBe(false);
    expect(test.server.mutations().flat().map(({ record }) => record.label)).toEqual(["Refused title"]);
  });

  it("ends Duplicate when the source title keeps retrying and lets the source save later", async () => {
    await open("Old title");
    test.server.records.set(noteId, { id: noteId, label: "Old title", contentType: NodeType.NODULAR_MARKDOWN });
    node.update((current) => ({ ...current, contentType: NodeType.NODULAR_MARKDOWN }));
    test.server.refuseForNow();
    node.holdLabel("Waiting title");
    const duplicate = resolveNodeContextMenu(node.get(), ResourceAccessPoint.SELF)
      .flatMap(({ items }) => items ?? [])
      .find(({ value }) => value === "duplicate");
    expect(duplicate?.callback).toBeDefined();
    let finished = false;
    const copying = Promise.resolve(duplicate?.callback?.()).then(() => (finished = true));
    await pass(10_100);
    expect(finished).toBe(true);
    await copying;
    expect(get(toasts).map(({ message }) => message)).toContain(
      "Duplicate timed out. Changes are still saving."
    );
    expect(test.server.records.size).toBe(1);
    expect(isAskedBeforeLeaving()).toBe(true);

    test.server.intercept = undefined;
    await pass(60_000);
    expect(savedTitle()).toBe("Waiting title");
    expect(test.server.records.size).toBe(1);
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("reopens the Overview title after a permanent refusal and keeps it unsaved", async () => {
    await open("Old title");
    node.update((current) => ({ ...current, createdAt: new Date(0), contentType: NodeType.NODULAR_MARKDOWN }));
    render(NodeDefaultRightPane, { props: { node } });
    const finish = test.server.holdNextSave(refuse());
    await type("Refused title");
    const input = document.querySelector<HTMLInputElement>(pageField)!;
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.keyUp(input, { key: "Enter" });
    expect(node.get().isInEditMode).toBe(false);
    finish();
    await pass(0);
    const reopened = document.querySelector<HTMLInputElement>(pageField)!;
    expect(reopened.value).toBe("Refused title");
    expect(savedTitle()).toBe("Old title");
    expect(isAskedBeforeLeaving()).toBe(true);
    await fireEvent.keyDown(reopened, { key: "Enter" });
    await fireEvent.keyUp(reopened, { key: "Enter" });
    await pass(0);
    expect(savedTitle()).toBe("Refused title");
  });

  it("keeps a newer body title when an older top-bar title is still queued", async () => {
    await openToolbar();
    test.server.refuseForNow(1);
    await type("First");
    await pass(1_500);
    await type("Second");
    await pass(1_500);
    node.holdLabel("Newer body title");
    await pass(10_000);
    expect(savedTitle()).toBe("Newer body title");
    expect(test.server.mutations().flat().map(({ record }) => record.label))
      .toEqual(["First", "Newer body title"]);
  });

  it("lets Cancel restore the title after a tab-hide save", async () => {
    await openToolbar();
    await type("New");
    hideTab();
    await pass(0);
    expect(savedTitle()).toBe("New");
    await fireEvent.click(document.querySelector('button[aria-label="Cancel"]')!);
    await pass(0);
    expect(savedTitle()).toBe("Old title");
  });

  it("waits for a typing pause in the top bar and lets Cancel restore the title", async () => {
    await openToolbar();
    await type("New");
    await pass(1_400);
    expect(test.server.mutations()).toHaveLength(0);
    await pass(100);
    expect(savedTitle()).toBe("New");
    await fireEvent.click(document.querySelector('button[aria-label="Cancel"]')!);
    await pass(0);
    expect(savedTitle()).toBe("Old title");
  });

  it("asks only about an unconfirmed top-bar title", async () => {
    await openToolbar();
    await type("New");
    await type("Old title");
    expect(isAskedBeforeLeaving()).toBe(false);
    await pass(1_500);
    expect(test.server.mutations()).toHaveLength(0);
  });

  it("drops a queued top-bar title when the edit's account closes", async () => {
    const first = get(datafnRuntime)!.namespace;
    await openToolbar();
    test.server.refuseForNow();
    await type("First");
    await pass(1_500);
    await type("Second");
    await pass(1_500);
    await openDirectDatafn("user-two");
    test.server.intercept = undefined;
    await pass(5_000);
    expect(savedTitle()).toBe("Old title");
    const accounts = test.server.requests
      .filter(({ endpoint }) => endpoint === "mutation")
      .map(({ account }) => account);
    expect(new Set(accounts)).toEqual(new Set([first]));
  });

  it.each([
    ["is being replaced", false],
    ["is not open yet when the field appears", true]
  ])("saves a top-bar title typed while the runtime %s", async (_name, isOpenedDuring) => {
    await open("Old title");
    if (!isOpenedDuring) renderToolbar(node);
    await destroyNucleumDatafn();
    if (isOpenedDuring) renderToolbar(node);
    await type("Typed meanwhile");
    expect(isAskedBeforeLeaving()).toBe(true);
    await fireEvent.keyDown(document.querySelector(pageField)!, { key: "Enter" });
    await pass(10);
    expect(savedTitle()).toBe("Old title");
    await openDirectDatafn();
    await pass(10);
    expect(savedTitle()).toBe("Typed meanwhile");
    expect(node.get().isInEditMode).toBe(false);
  });

  it("leaves a newer title on the server when a top-bar title waited for the runtime", async () => {
    await openToolbar();
    await destroyNucleumDatafn();
    await type("Typed meanwhile");
    await fireEvent.keyDown(document.querySelector(pageField)!, { key: "Enter" });
    await pass(10);
    test.server.records.set(noteId, { id: noteId, label: "Newer title" });
    await openDirectDatafn();
    await pass(5_000);
    expect(savedTitle()).toBe("Newer title");
    expect(document.querySelector<HTMLInputElement>(pageField)?.value).toBe("Typed meanwhile");
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it("leaves a newer title on the server when a second one waited behind a refused one", async () => {
    await openToolbar();
    test.server.refuseForNow();
    await type("First");
    await pass(1_500);
    await type("Second");
    await pass(1_500);
    await destroyNucleumDatafn();
    test.server.intercept = undefined;
    test.server.records.set(noteId, { id: noteId, label: "Newer title" });
    await openDirectDatafn();
    await pass(5_000);
    expect(savedTitle()).toBe("Newer title");
    expect(document.querySelector<HTMLInputElement>(pageField)?.value).toBe("Second");
    expect(isAskedBeforeLeaving()).toBe(true);
  });

  it("sends a collection title at once or not at all, never after the runtime was replaced", async () => {
    const id = "collection:one";
    const state = writable({ id, label: "Old title", isInEditMode: true });
    const modify = vi.fn(async () => undefined);
    renderToolbar({ id, subscribe: state.subscribe, modify, toggleEditMode: () => {} });
    await destroyNucleumDatafn();
    await type("Typed meanwhile");
    await fireEvent.keyDown(document.querySelector(pageField)!, { key: "Enter" });
    await pass(0);
    expect(modify).toHaveBeenCalledTimes(1);
    await openDirectDatafn();
    await pass(5_000);
    expect(modify).toHaveBeenCalledTimes(1);
  });

  it("lets Escape restore the title of a collection after a tab-hide save", async () => {
    const id = "collection:one";
    const state = writable({ id, label: "Old title", isInEditMode: true });
    const saves: string[] = [];
    renderToolbar({
      id,
      subscribe: state.subscribe,
      modify: async ({ label }) => {
        saves.push(label);
        state.update((current) => ({ ...current, label }));
      },
      toggleEditMode: (isInEditMode) =>
        state.update((current) => ({ ...current, isInEditMode }))
    });
    await type("New");
    hideTab();
    await pass(0);
    expect(saves).toEqual(["New"]);
    await fireEvent.keyDown(document.querySelector(pageField)!, { key: "Escape" });
    await pass(0);
    expect(saves).toEqual(["New", "Old title"]);
    expect(get(state)).toMatchObject({ label: "Old title", isInEditMode: false });
  });

  it.each([
    ["with a keyboard", false, pageField],
    ["in the toolbar of a touch device", true, toolbarField],
    ["in the page of a touch device", true, pageField]
  ])("holds and sends what is typed %s", async (_name, isTouchDevice, field) => {
    await openPanel("Old title", isTouchDevice);
    await type("New title", field);
    expect(isAskedBeforeLeaving()).toBe(true);
    expect(test.server.mutations()).toHaveLength(0);
    hideTab();
    await pass(0);
    expect(test.server.mutations()).toHaveLength(1);
    expect(savedTitle()).toBe("New title");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("sends one save for touch typing with pauses over a second", async () => {
    await openPanel("Old title", true);
    for (const text of ["N", "Ne", "New"]) {
      await type(text, toolbarField);
      await pass(1_200);
    }
    await pass(1_500);
    expect(test.server.mutations()).toHaveLength(1);
    expect(savedTitle()).toBe("New");
  });

  it.each([
    ["before it is sent", "Old title", 100],
    ["after it was sent", "Old title", 2_000],
    ["of a note without a title", undefined, 100]
  ])("Cancel takes back a title %s", async (_name, title, wait) => {
    await openPanel(title);
    await type("Half");
    await pass(wait);
    await fireEvent.click(document.querySelector('button[aria-label="Cancel"]')!);
    await pass(2_000);
    expect(savedTitle() ?? "").toBe(title ?? "");
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("waits for Save in a panel with offline storage", async () => {
    await openPanel("Old title");
    datafnRuntime.update((runtime) => runtime && { ...runtime, mode: "sync" });
    await type("New title");
    await pass(5_000);
    expect(test.server.mutations()).toHaveLength(0);
    expect(isAskedBeforeLeaving()).toBe(false);
  });

  it("asks in the top bar while its text is unsaved or refused, and saves when the tab is hidden", async () => {
    await openToolbar();
    test.server.refuseForGood();
    await type("New title");
    expect(isAskedBeforeLeaving()).toBe(true);
    hideTab();
    await pass(2_000);
    expect(node.get().label).toBe("Old title");
    expect(document.querySelector("input")?.value).toBe("New title");
    expect(isAskedBeforeLeaving()).toBe(true);
    test.server.intercept = undefined;
    hideTab();
    await pass(0);
    expect(savedTitle()).toBe("New title");
    expect(isAskedBeforeLeaving()).toBe(false);
  });
});

async function openToolbar() {
  await open("Old title");
  renderToolbar(node);
}

function renderToolbar(store: EditableTitleStore) {
  render(ContextZoneEditableTitle, {
    props: {
      store, label: "Old title", placeholder: "Enter title",
      inputLabel: "Title", renameLabel: "Rename", testId: "title"
    }
  });
}
