import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import context from "@nucleum/client/runtime/context.store";
import { datafnRuntime } from "@nucleum/datafn/datafn.store";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import {
  hideTab,
  isAskedBeforeLeaving,
  openDirectDatafn,
  pass,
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

import { ActiveNodeStore } from "@nucleum/features/memory/node/node.store";
import MediaNodeCwTitlePanel from "@nucleum/features/memory/node/MediaNodeCwTitlePanel.svelte";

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
    expect(test.server.mutations()).toHaveLength(1);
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
  render(ContextZoneEditableTitle, {
    props: {
      store: node, label: "Old title", placeholder: "Enter title",
      inputLabel: "Title", renameLabel: "Rename", testId: "title"
    }
  });
}
