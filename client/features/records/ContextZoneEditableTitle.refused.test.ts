import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { ActiveNodeStore } from "@nucleum/features/memory/node/node.store";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import {
  hideTab,
  isAskedBeforeLeaving,
  openDirectDatafn,
  pass,
  signInElsewhere,
  useDirectDatafn
} from "@tests/fixtures/direct-datafn";
import ContextZoneEditableTitle from "./ContextZoneEditableTitle.svelte";

const noteId = "node:refused-title";
const storedTitle = "Stored title";
const typedTitle = "Typed title";
let node: ActiveNodeStore;

const test = useDirectDatafn(async ({ records }) => {
  const contentType = NodeType.NODULAR_MARKDOWN;
  records.set(noteId, { id: noteId, label: storedTitle, contentType });
});

const box = () => screen.queryByTestId("title-input") as HTMLInputElement | null;
const sentTitles = () => test.server.mutations().flat().map(({ record }) => record.label);
const type = (value: string) => fireEvent.input(box()!, { target: { value } });

async function openNote() {
  cleanup();
  node = new ActiveNodeStore(noteId);
  await node.init({ accessPoint: ResourceAccessPoint.SELF });
  render(ContextZoneEditableTitle, {
    props: {
      store: node,
      label: "Shown title",
      placeholder: "Enter title",
      inputLabel: "Title",
      renameLabel: "Rename",
      testId: "title"
    }
  });
  await pass(10);
}

async function rename(title: string) {
  node.toggleEditMode(true);
  await pass(10);
  await type(title);
}

/** Types a title whose save is refused for now, and closes the box while it waits for its retry. */
async function closeOnWaitingTitle() {
  test.server.refuseForNow(1);
  await rename(typedTitle);
  await pass(1_500);
  node.toggleEditMode(false);
  await tick();
  expect(box()).toBeNull();
  expect(sentTitles()).toEqual([typedTitle]);
}

async function refuseRetry() {
  test.server.refuseForGood();
  await pass(5_000);
  expect(sentTitles()).toEqual([typedTitle, typedTitle]);
}

beforeEach(openNote);
afterEach(() => {
  cleanup();
  toasts.reset();
});

describe("a title whose retried save is refused for good after its box closed", () => {
  it("comes back in the open box without the focus, and Enter sends it again", async () => {
    await closeOnWaitingTitle();
    await refuseRetry();
    expect(box()).toHaveValue(typedTitle);
    expect(document.activeElement).not.toBe(box());
    expect(node.get().label).toBe(storedTitle);
    expect(isAskedBeforeLeaving()).toBe(true);

    test.server.intercept = undefined;
    await fireEvent.keyDown(box()!, { key: "Enter" });
    await pass(10);
    expect(sentTitles()).toEqual([typedTitle, typedTitle, typedTitle]);
    expect(test.server.records.get(noteId)?.label).toBe(typedTitle);
    expect(box()).toBeNull();
  });

  it("is sent again by Enter also when the note already shows it", async () => {
    await closeOnWaitingTitle();
    await openNote();
    expect(node.get().label).toBe(typedTitle);
    await rename("Other");
    await type(typedTitle);
    await refuseRetry();
    test.server.intercept = undefined;
    await fireEvent.keyDown(box()!, { key: "Enter" });
    await pass(10);
    expect(test.server.records.get(noteId)?.label).toBe(typedTitle);
  });

  it("leaves a newer title that is being typed", async () => {
    await closeOnWaitingTitle();
    await pass(4_000);
    await rename("Newer title");
    test.server.refuseForGood();
    await pass(1_000);
    expect(box()).toHaveValue("Newer title");
  });

  it("waits for its own note to be opened again, and Escape drops it", async () => {
    await closeOnWaitingTitle();
    cleanup();
    await refuseRetry();
    await openNote();
    expect(box()).toHaveValue(typedTitle);
    await fireEvent.keyDown(box()!, { key: "Escape" });
    await pass(10);
    expect(box()).toBeNull();
    await openNote();
    expect(box()).toBeNull();
    expect(sentTitles()).toEqual([typedTitle, typedTitle]);
  });

  it("keeps a refused title held while signed out in another tab", async () => {
    await closeOnWaitingTitle();
    signInElsewhere();
    await refuseRetry();
    expect(box()).toBeNull();
    expect(test.server.records.get(noteId)?.label).toBe(storedTitle);
    expect(isAskedBeforeLeaving()).toBe(true);

    hideTab();
    signInElsewhere("user-one");
    const visible = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(10);
    visible.mockRestore();
    vi.restoreAllMocks();
    expect(box()).toHaveValue(typedTitle);
    test.server.intercept = undefined;
    await fireEvent.keyDown(box()!, { key: "Enter" });
    await pass(10);
    expect(test.server.records.get(noteId)?.label).toBe(typedTitle);
    expect(new Set(test.server.requests.filter(({ endpoint }) => endpoint === "mutation")
      .map(({ account }) => account))).toEqual(new Set(["user:user-one"]));
  });

  it.each([
    ["in another tab", async () => signInElsewhere("user-two")],
    ["in this tab", () => openDirectDatafn("user-two")]
  ])("is not shown to another account that signed in %s", async (_name, signIn) => {
    await closeOnWaitingTitle();
    cleanup();
    await refuseRetry();
    await signIn();
    await openNote();
    expect(box()).toBeNull();
    expect(node.get().label).toBe(storedTitle);
  });

  it("does not replace a title typed in the note's body since", async () => {
    await closeOnWaitingTitle();
    node.holdLabel("Body title");
    test.server.refuseForGood();
    await pass(5_000);
    expect(box()).toBeNull();
  });
});
