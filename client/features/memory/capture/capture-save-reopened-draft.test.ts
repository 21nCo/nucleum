import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  window.matchMedia ??= () => ({ matches: false }) as MediaQueryList;
  return { mutate: vi.fn() };
});

vi.mock("@nucleum/shell/navigation/navigation", () => ({
  navigation: { closeResource: vi.fn(), openResource: vi.fn() }
}));
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: vi.fn(() => true) }
}));
vi.mock("@nucleum/features/memory/capture/capture-location", () => ({
  resolveLocation: vi.fn(async () => undefined)
}));
vi.mock("@nucleum/datafn/datafn.store", () => {
  const mutate = vi.fn(async () => ({ ok: true }));
  return {
    datafn: {
      capture: { mutate: mocks.mutate },
      node: { mutate },
      table: () => ({ mutate })
    }
  };
});

import { generateResourceId } from "@nucleum/datafn/id.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { ActiveCaptureStore } from "./capture.store";
import type { ICapture } from "./capture.type";
import CaptureTitle from "./CaptureTitle.svelte";

type Mutation = { operation: string; id: string; record?: Partial<ICapture> };
type Outcome = "removed" | "refused" | "failed";

let draftId: IRecordId;
let capture: ActiveCaptureStore;
const stored = new Map<string, Partial<ICapture>>();
/** Ends the removal that was started. */
let endRemoval: (outcome: Outcome) => void;

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const bodyOf = (text: string) => ({
  blocks: [
    {
      id: "node:fake-block" as IRecordId,
      contentType: NodeType.SIMPLE_TEXT as const,
      body: text
    }
  ]
});

function typeText(text: string) {
  capture.update((store) => ({ ...store, body: bodyOf(text) }));
  capture.onMdContentChanges(new CustomEvent("change"));
}

async function showTitle() {
  const { container, unmount } = render(CaptureTitle, {
    captureStore: capture
  });
  await wait(20);
  const title = container.querySelector("[contenteditable]")!;
  const type = (text: string) => {
    title.textContent = text;
    return fireEvent.input(title);
  };
  return { title, type, unmount };
}

/** Saves the note. The Save button resets Capture afterwards, the shortcut does not. */
async function save(how: "shortcut" | "Save button") {
  const saved = capture.save();
  await wait(0);
  if (how === "Save button") capture.reset();
  return saved.catch(() => undefined);
}

/** Opens a copy of the draft, as the drafts list does. */
const open = (draft: Partial<ICapture>) =>
  capture.load({ ...draft, id: draftId } as ICapture);

/** Saves a note with this title and opens the old copy of its draft after the removal. */
async function openOldCopy(label: string) {
  capture.update((store) => ({
    ...store,
    label,
    body: bodyOf("Saved text")
  }));
  void save("shortcut");
  await wait(0);
  endRemoval("removed");
  await wait(0);
  mocks.mutate.mockClear();
  open({ label, body: bodyOf("Saved text") });
  return showTitle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  stored.clear();
  mocks.mutate.mockReset().mockImplementation(async (mutation: Mutation) => {
    const { operation, id, record } = mutation;
    if (operation !== "delete") {
      stored.set(id, structuredClone({ ...stored.get(id), ...record }));
      return { ok: true };
    }
    return new Promise((resolve, reject) => {
      endRemoval = (outcome) => {
        if (outcome === "removed") stored.delete(id);
        if (outcome === "failed") reject(new Error("fake failure"));
        else resolve({ ok: outcome === "removed" });
      };
    });
  });
  draftId = generateResourceId(Resource.capture);
  capture = ActiveCaptureStore.resolve(draftId) as ActiveCaptureStore;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each<[Parameters<typeof save>[0], Outcome]>([
  ["shortcut", "failed"],
  ["shortcut", "refused"],
  ["Save button", "failed"],
  ["Save button", "refused"]
])(
  "saves title, text and links typed into a draft that is opened again (%s, removal %s)",
  async (how, outcome) => {
    typeText("Saved text");
    await wait(1000);
    void save(how);
    await wait(0);
    endRemoval(outcome);
    await wait(0);
    open(stored.get(draftId)!);
    const { type } = await showTitle();

    await type("Typed title");
    typeText("Typed text");
    void capture.directLink({ id: "node:fake-linked" } as never);
    await wait(1000);

    expect(stored.get(draftId)).toMatchObject({
      label: "Typed title",
      body: bodyOf("Typed text"),
      links: [expect.objectContaining({ to: "node:fake-linked" })]
    });
  }
);

it("stores text a second after typing and shows no message", async () => {
  typeText("Saved text");
  await wait(1000);
  void save("shortcut");
  await wait(0);
  endRemoval("failed");
  await wait(0);
  const shown = [vi.spyOn(toasts, "trigger"), vi.spyOn(toasts, "error")];
  open(stored.get(draftId)!);

  typeText("Typed text");
  await wait(900);
  expect(stored.get(draftId)?.body).toEqual(bodyOf("Saved text"));
  await wait(100);

  expect(stored.get(draftId)?.body).toEqual(bodyOf("Typed text"));
  for (const toast of shown) expect(toast).not.toHaveBeenCalled();
});

it.each<[Parameters<typeof save>[0], Outcome]>([
  ["shortcut", "removed"],
  ["shortcut", "failed"],
  ["Save button", "removed"],
  ["Save button", "failed"]
])(
  "writes nothing for an edit from before the save that is due after it (%s, removal %s)",
  async (how, outcome) => {
    const { type, unmount } = await showTitle();
    await type("Saved title");
    typeText("Saved text");
    void save(how);
    await wait(0);
    unmount();
    mocks.mutate.mockClear();

    open({ label: "Saved title", body: bodyOf("Saved text") });
    endRemoval(outcome);
    await wait(2000);

    expect(mocks.mutate).not.toHaveBeenCalled();
  }
);

it("writes nothing for a late key press in the saved draft", async () => {
  const { type } = await showTitle();
  typeText("Saved text");
  void save("shortcut");
  await wait(0);
  endRemoval("removed");
  mocks.mutate.mockClear();

  await type("Late title");
  typeText("Late text");
  await wait(2000);

  expect(mocks.mutate).not.toHaveBeenCalled();
});

it.each([
  ["a plain title", "Saved title"],
  ["a link", "See [site](https://example.com) now"],
  ["a link with http", "See [site](http://example.com) now"],
  ["an ampersand in an address", "[site](https://example.com/?a=1&b=2)"],
  ["a pasted ampersand", "A & B"]
])(
  "does not bring a removed draft back without typing (%s)",
  async (_what, label) => {
    const { title } = await openOldCopy(label);
    await wait(2000);
    await fireEvent.keyUp(title, { key: "ArrowLeft" });
    await wait(2000);

    expect(mocks.mutate).not.toHaveBeenCalled();
  }
);

it("saves a title that is typed into the old copy of a removed draft", async () => {
  const { type } = await openOldCopy("A & B");

  await type("A & C");
  await wait(1000);

  expect(stored.get(draftId)?.label).toBe("A &amp; C");
});
