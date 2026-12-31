import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { startTitleRename } from "@nucleum/features/records/title-rename";
import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
import { ResourceActions } from "@nucleum/features/records/resource.actions";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";

const NODE_ID = "node:fake-image" as unknown as IRecordId;
const NOTE_ID = "node:fake-note" as unknown as IRecordId;
const STORED = "Stored title";

const { mutate, noteTitle, opened } = vi.hoisted(() => ({
  mutate: vi.fn(async (_operation: Record<string, unknown>) => ({})),
  /** The note's own title editor: its props, and the text it read when it was shown. */
  noteTitle: { props: {} as NoteTitleProps, text: "" },
  opened: { id: "", contentType: "" }
}));
type NoteTitleProps = {
  content?: string;
  onChange?: (event: CustomEvent<string>) => void;
  onDebouncedChange?: (event: CustomEvent<string>) => void;
};

vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const node = {
    select: async () => ({
      ...opened,
      label: "Stored title",
      createdAt: new Date(0)
    }),
    query: async () => ({ data: [] }),
    mutate
  };
  return {
    ...actual,
    datafn: new Proxy(actual.datafn, {
      get: (target, key) => (key === "node" ? node : Reflect.get(target, key))
    })
  };
});
vi.mock(
  "@nucleum/features/memory/node/floatingBar/CollectionsLane.svelte",
  () => ({ default: () => {} })
);
vi.mock(
  "@nucleum/features/collections/properties/PropertiesPane.svelte",
  () => ({ default: () => {} })
);
vi.mock(
  "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte",
  () => ({
    default: (_anchor: unknown, props: NoteTitleProps) => {
      noteTitle.props = props;
      noteTitle.text = props.content ?? "";
    }
  })
);
vi.mock(
  "@nucleum/features/memory/node/content/NodeContent.svelte",
  () => ({ default: () => {} })
);

const { ActiveNodeStore } = await import(
  "@nucleum/features/memory/node/node.store"
);
const { default: MediaNodeCwTitlePanel } = await import(
  "@nucleum/features/memory/node/MediaNodeCwTitlePanel.svelte"
);
const { default: NodeDefaultRightPane } = await import(
  "@nucleum/features/memory/node/rightPanel/NodeDefaultRightPane.svelte"
);
const { default: NonMediaNode } = await import(
  "@nucleum/features/memory/node/base/NonMediaNode.svelte"
);

let store: InstanceType<typeof ActiveNodeStore>;
let release: () => void;

const open = async (id: IRecordId, contentType: NodeType) => {
  Object.assign(opened, { id: id.toString(), contentType });
  store = ActiveNodeStore.resolve(id);
  release = ActiveNodeStore.retain(id);
  await store.init({
    accessMode: AccessMode.PAGE,
    accessPoint: ResourceAccessPoint.SELF
  });
};

const showOverview = () =>
  render(NodeDefaultRightPane, { props: { node: store } });
const showTopBarTitle = () =>
  render(ContextZoneEditableTitle, {
    props: {
      store,
      label: STORED,
      placeholder: "Enter title",
      inputLabel: "Title",
      renameLabel: "Rename",
      testId: "example-title"
    }
  });
type Shown = Pick<ReturnType<typeof showOverview>, "container" | "unmount">;

const field = (shown: Shown) =>
  waitFor(() => {
    const input = shown.container.querySelector<HTMLInputElement>(
      'input[placeholder="Enter title"]'
    );
    expect(input).not.toBeNull();
    return input!;
  });
const type = async (shown: Shown, value: string) =>
  fireEvent.input(await field(shown), { target: { value } });

afterEach(() => {
  cleanup();
  release();
  vi.unstubAllGlobals();
});

describe("Renaming a media item in its title field", () => {
  beforeEach(async () => {
    mutate.mockReset().mockResolvedValue({});
    await open(NODE_ID, NodeType.IMAGE);
  });

  const showTitlePanel = () =>
    render(MediaNodeCwTitlePanel, { props: { node: store } });
  const press = async (name: "Save" | "Cancel") =>
    fireEvent.click(await waitFor(() => {
      const button = document.querySelector(`button[aria-label="${name}"]`);
      expect(button).not.toBeNull();
      return button!;
    }));
  const savedLabels = () =>
    mutate.mock.calls.map(
      ([operation]) => (operation.record as { label?: string }).label
    );

  it("returns to the open field on a second Rename, keeping what was typed", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    const input = await field(panel);
    await waitFor(() => expect(document.activeElement).toBe(input));
    await type(panel, "Half typed");
    input.blur();
    expect(document.activeElement).not.toBe(input);

    startTitleRename(NODE_ID);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe("Half typed");
  });

  it("ignores the menu's Enter release and saves when Enter is pressed in the title", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    const input = await field(panel);
    await fireEvent.keyUp(input, { key: "Enter" });
    expect(store.get().isInEditMode).toBe(true);
    await type(panel, "Keyboard title");

    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.keyUp(input, { key: "Enter" });
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    expect(savedLabels()).toEqual(["Keyboard title"]);
  });

  it("keeps a title saved in the top bar on Cancel in a field opened after it", async () => {
    store.toggleEditMode(true);
    const topBar = showTopBarTitle();
    await type(topBar, "Saved title");
    const input = await field(topBar);
    input.focus();
    input.blur();
    await waitFor(() => expect(savedLabels()).toEqual(["Saved title"]));
    topBar.unmount();

    await type(showTitlePanel(), "Other title");
    await press("Cancel");
    expect(store.get()).toMatchObject({
      label: "Saved title",
      isInEditMode: false
    });
    expect(savedLabels().at(-1)).toBe("Saved title");
  });
});

describe("Titles of a note open in several fields", () => {
  let stored: string;
  /** What each next write waits for; later writes succeed at once. */
  let writes: Promise<unknown>[];

  beforeEach(async () => {
    stored = STORED;
    writes = [];
    mutate.mockReset().mockImplementation(async (operation) => {
      const { label } = operation.record as { label: string };
      await writes.shift();
      stored = label;
      return {};
    });
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      disconnect() {}
    });
    await open(NOTE_ID, NodeType.NODULAR_MARKDOWN);
    store.toggleEditMode(true);
  });

  const showNote = () => render(NonMediaNode, { props: { node: store } });
  const typeInNote = (text: string) => {
    noteTitle.text = text;
    noteTitle.props.content = text;
  };
  /** The save of the note's own title, a second after the last key. */
  const saveNoteTitle = () =>
    noteTitle.props.onDebouncedChange?.(
      new CustomEvent("debouncedChange", { detail: noteTitle.text })
    );
  const holdWrite = () => {
    let finish = () => {};
    writes.push(new Promise<void>((resolve) => (finish = resolve)));
    return () => finish();
  };
  /** Lets a write that just finished run its follow-up steps. */
  const settle = async () => {
    for (let step = 0; step < 20; step += 1) await tick();
  };
  const leave = async (topBar: Shown) => {
    const input = await field(topBar);
    input.focus();
    input.blur();
  };

  const cases: [string, string, () => Promise<void>][] = [
    [
      "a title left in the overview, then a key pressed in the note",
      "Overview title",
      async () => {
        const overview = showOverview();
        await type(overview, "Overview title");
        overview.unmount();
        showNote();
        const finish = holdWrite();
        store.toggleEditMode(false);
        await tick();
        finish();
        await settle();
        typeInNote(noteTitle.text);
        saveNoteTitle();
      }
    ],
    [
      "a title confirmed in the top bar, then one typed in the note that fails to save",
      "Confirmed title",
      async () => {
        const topBar = showTopBarTitle();
        await type(topBar, "First title");
        const finish = holdWrite();
        await leave(topBar);
        await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
        await type(topBar, "Confirmed title");
        await fireEvent.keyDown(await field(topBar), { key: "Enter" });
        showNote();
        typeInNote("Note title");
        finish();
        await waitFor(() => expect(stored).toBe("Confirmed title"));
        mutate.mockRejectedValueOnce(new Error("Fake failure"));
        const modify = store.modify.bind(store);
        vi.spyOn(store, "modify").mockImplementationOnce((change) =>
          modify(change).catch(() => undefined)
        );
        saveNoteTitle();
      }
    ],
    [
      "a title saved in the top bar, Cancel, then the note's title changed and changed back",
      "Top bar title",
      async () => {
        const overview = showOverview();
        await type(overview, "Overview title");
        overview.unmount();
        const topBar = showTopBarTitle();
        await type(topBar, "Top bar title");
        await leave(topBar);
        await waitFor(() => expect(stored).toBe("Top bar title"));
        const finish = holdWrite();
        await fireEvent.keyDown(await field(topBar), { key: "Escape" });
        showNote();
        typeInNote("Temporary title");
        typeInNote("Top bar title");
        finish();
        await settle();
        saveNoteTitle();
      }
    ]
  ];

  it.each(cases)("keeps %s", async (_name, expected, run) => {
    await run();
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    await settle();
    expect(stored).toBe(expected);
  });

  it("does not flush a body draft over a top-bar rename", async () => {
    showNote();
    const oldEditor = noteTitle.props;
    typeInNote("Older body title");
    oldEditor.onChange?.(new CustomEvent("change", { detail: "Older body title" }));
    const topBar = showTopBarTitle();
    await type(topBar, "Newer top-bar title");
    await fireEvent.keyDown(await field(topBar), { key: "Enter" });
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));

    oldEditor.onDebouncedChange?.(new CustomEvent("debouncedChange", { detail: "Older body title" }));
    const copy = vi.fn(async () => stored);
    await new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
    expect(await copy.mock.results[0]?.value).toBe("Newer top-bar title");
    expect(stored).toBe("Newer top-bar title");
  });

  it.each(["body", "Overview"])("flushes a current %s title before copying", async (editor) => {
    const title = `Current ${editor} title`;
    if (editor === "body") {
      showNote();
      changeBodyTitle(title);
    } else {
      await type(showOverview(), title);
    }
    const copy = vi.fn(async () => stored);
    await new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
    expect(await copy.mock.results[0]?.value).toBe(title);
  });

  it.each(["body", "Overview", "top bar"])("fails Duplicate when the waiting %s title is refused", async (editor) => {
    const title = `Refused ${editor} title`;
    mutate.mockResolvedValueOnce({ ok: false });
    if (editor === "body") {
      showNote();
      changeBodyTitle(title);
    } else {
      await type(editor === "Overview" ? showOverview() : showTopBarTitle(), title);
    }
    const copy = vi.fn(async () => stored);
    const toast = vi.spyOn(toasts, "error").mockImplementation(() => {});
    try {
      await new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
      expect(mutate).toHaveBeenCalledWith(expect.objectContaining({
        record: expect.objectContaining({ label: title })
      }));
      expect(copy).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith("Couldn't duplicate this item");
    } finally {
      toast.mockRestore();
    }
  });

  function changeBodyTitle(text: string) {
    typeInNote(text);
    noteTitle.props.onChange?.(new CustomEvent("change", { detail: text }));
  }

  it("saves the third body title when the first write is slow", async () => {
    showNote();
    const labels = ["First body title", "Second body title", "Third body title"];
    const finish = labels.map(() => holdWrite());
    try {
      for (const label of labels) {
        changeBodyTitle(label);
        saveNoteTitle();
        await waitFor(() => expect(mutate).toHaveBeenCalledWith(expect.objectContaining({
          record: expect.objectContaining({ label })
        })));
      }
    } finally {
      finish.forEach((resolve) => resolve());
    }
    const copy = vi.fn(async () => stored);
    await new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
    expect(await copy.mock.results[0]?.value).toBe("Third body title");
  });

  it("copies the newest body title when a note is open in two panes", async () => {
    showNote();
    const firstEditor = noteTitle.props;
    showNote();
    firstEditor.onChange?.(new CustomEvent("change", { detail: "First pane title" }));
    changeBodyTitle("Second pane title");

    const copy = vi.fn(async () => stored);
    await new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
    expect(await copy.mock.results[0]?.value).toBe("Second pane title");
    expect(stored).toBe("Second pane title");
  });

  it.each(["debounce", "Duplicate"])("keeps newer body text after a refused save started by %s", async (trigger) => {
    showNote();
    const refused = Promise.withResolvers<Record<string, unknown>>();
    mutate.mockImplementationOnce(() => refused.promise);
    changeBodyTitle("First title");
    const copy = vi.fn(async () => stored);
    let pendingCopy: unknown;
    if (trigger === "Duplicate") {
      pendingCopy = new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
    } else {
      saveNoteTitle();
    }
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    changeBodyTitle("Newer title");
    refused.resolve({ ok: false, errors: [{ code: "INTERNAL" }] });
    await pendingCopy;
    await settle();
    expect.soft(store.get().label).toBe("Newer title");
    saveNoteTitle();
    await waitFor(() => expect(stored).toBe("Newer title"));
  });

  it.each([
    { field: "notes", before: "Stored note", draft: "Edited note", throws: false },
    { field: "cover", before: "file:test-cover", draft: "", throws: false },
    { field: "notes", before: "Stored note", draft: "Edited note", throws: true }
  ] as const)("keeps the newer body title when saving $field fails (throws=$throws)", async ({ field, before, draft, throws }) => {
    store.update((node) => ({ ...node, [field]: before }));
    showNote();
    const response = Promise.withResolvers<Record<string, unknown>>();
    mutate.mockImplementationOnce(() => response.promise);
    const save = store.modify({ [field]: draft });
    const result = throws
      ? expect(save).rejects.toThrow("Test save failed")
      : expect(save).resolves.toBeUndefined();
    await waitFor(() => expect(mutate).toHaveBeenCalledWith(expect.objectContaining({
      record: expect.objectContaining({ [field]: draft })
    })));
    changeBodyTitle("Newer title");
    if (throws) response.reject(new Error("Test save failed"));
    else response.resolve({ ok: false });
    await result;
    expect.soft(store.get()).toMatchObject({
      label: "Newer title",
      [field]: throws ? before : draft
    });
    saveNoteTitle();
    await waitFor(() => expect(stored).toBe("Newer title"));
  });

  it.each([
    ["side note", { notes: "Edited note" }],
    ["cover", { cover: "" }],
    ["title", { label: "Edited title" }]
  ] as const)("fails Duplicate while a pending %s save returns a refusal", async (_editor, change) => {
    const response = Promise.withResolvers<Record<string, unknown>>();
    mutate.mockImplementationOnce(() => response.promise);
    const save = expect(store.modify(change)).resolves.toBeUndefined();
    const copy = vi.fn(async () => stored);
    const toast = vi.spyOn(toasts, "error").mockImplementation(() => {});
    try {
      const duplicate = new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
      response.resolve({ ok: false });
      await save;
      await duplicate;
      expect(copy).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith("Couldn't duplicate this item");
    } finally {
      toast.mockRestore();
    }
  });

  it("reopens the Overview field with the typed title when saving throws", async () => {
    const response = Promise.withResolvers<Record<string, unknown>>();
    mutate.mockImplementationOnce(() => response.promise);
    const overview = showOverview();
    await type(overview, "Unsaved Overview title");
    const input = await field(overview);
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.keyUp(input, { key: "Enter" });
    expect(store.get().isInEditMode).toBe(false);
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    response.reject(new Error("Test save failed"));
    expect((await field(overview)).value).toBe("Unsaved Overview title");
    expect(store.get().isInEditMode).toBe(true);
  });

  it("duplicates the last saved title after a refused overview save closes", async () => {
    const overview = showOverview();
    let refuse = () => {};
    mutate.mockImplementationOnce(() => new Promise((_, reject) => {
      refuse = () => reject(new Error("Test title save refused"));
    }));
    await type(overview, "Refused overview title");
    const input = await field(overview);
    const copy = vi.fn(async () => stored);
    const duplicate = new ResourceActions(store.get()).duplicate(copy)[0].callback!;
    try {
      await fireEvent.keyDown(input, { key: "Enter" });
      await fireEvent.keyUp(input, { key: "Enter" });
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
      expect(store.get().isInEditMode).toBe(false);
    } finally {
      refuse();
    }
    await settle();
    await duplicate();
    expect(await copy.mock.results[0]?.value).toBe(STORED);
  });

  it("keeps the Overview rename after two body debounces on a slow connection", async () => {
    const overview = showOverview();
    const input = await field(overview);
    showNote();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mutate.mockImplementation(async ({ record }) => {
        const response = new Promise<void>((resolve) => setTimeout(resolve, 3000));
        await response;
        const label = (record as { label?: string }).label;
        if (label !== undefined) stored = label;
        return {};
      });
      for (const label of ["Body one", "Body two"]) {
        changeBodyTitle(label);
        await vi.advanceTimersByTimeAsync(1000);
        saveNoteTitle();
        await settle();
        expect.soft(mutate).toHaveBeenCalledWith(expect.objectContaining({
          record: expect.objectContaining({ label })
        }));
      }
      await fireEvent.input(input, { target: { value: "Overview rename" } });
      await fireEvent.keyDown(input, { key: "Enter" });
      await fireEvent.keyUp(input, { key: "Enter" });
      await vi.advanceTimersByTimeAsync(7000);
      expect(stored).toBe("Overview rename");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the newer body title when a top-bar confirmation is still saving", async () => {
    showNote();
    const topBar = showTopBarTitle();
    const finish = holdWrite();
    const finishBody = holdWrite();
    await type(topBar, "Confirmed top-bar title");
    await fireEvent.keyDown(await field(topBar), { key: "Enter" });
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    changeBodyTitle("Newer body title");
    saveNoteTitle();
    const duplicate = new ResourceActions(store.get()).duplicate(async () => stored)[0];
    const pendingCopy = duplicate.callback?.();
    await settle();
    finish();
    finishBody();
    await pendingCopy;
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    expect(stored).toBe("Newer body title");
  });

  it("saves the reopened Overview field only when its next title is confirmed", async () => {
    const overview = showOverview();
    const finish = holdWrite();
    let confirmed = false;
    mutate.mockImplementation(async (operation) => {
      const label = (operation.record as { label: string }).label;
      if (label === "Second Overview title" && !confirmed) {
        throw new Error("Test unconfirmed title refused");
      }
      await writes.shift();
      stored = label;
      return {};
    });
    async function enterTitle() {
      const input = await field(overview);
      await fireEvent.keyDown(input, { key: "Enter" });
      await fireEvent.keyUp(input, { key: "Enter" });
    }
    await type(overview, "First Overview title");
    await enterTitle();
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    store.toggleEditMode(true);
    await type(overview, "Second Overview title");
    finish();
    await settle();
    expect.soft(mutate).toHaveBeenCalledTimes(1);
    confirmed = true;
    await enterTitle();
    await waitFor(() => expect(stored).toBe("Second Overview title"));
  });

  it("autosaves a newer body title after a top-bar rename remounts the editor", async () => {
    showNote();
    const debounce = noteTitle.props.onDebouncedChange;
    const finish = holdWrite();
    const topBar = showTopBarTitle();
    await type(topBar, "Top-bar title");
    await fireEvent.keyDown(await field(topBar), { key: "Enter" });
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    changeBodyTitle("Newer body title");
    finish();
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    debounce?.(new CustomEvent("debouncedChange", { detail: "Newer body title" }));
    await waitFor(() => expect(stored).toBe("Newer body title"), { timeout: 2000 });
    expect(noteTitle.text).toBe("Newer body title");
  });

  it("does not send an unsent body title through another account", async () => {
    const { datafn } = await import("@nucleum/datafn/datafn.store");
    const namespace = datafn.currentNamespace();
    showNote();
    const finish = holdWrite();
    const copy = vi.fn(async () => {});
    let pendingCopy: Promise<unknown> | undefined;
    try {
      const topBar = showTopBarTitle();
      await type(topBar, "Top-bar title in original account");
      await leave(topBar);
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
      pendingCopy = Promise.resolve(new ResourceActions(store.get()).duplicate(copy)[0].callback?.());
      changeBodyTitle("Private title in original account");
      await datafn.switchContext({ namespace: "user:test-title-other-account" });
      saveNoteTitle();
    } finally {
      finish();
    }
    try {
      await pendingCopy;
      expect(copy).not.toHaveBeenCalled();
      expect(mutate.mock.calls.map(([operation]) => operation.record)).toEqual([
        expect.objectContaining({ label: "Top-bar title in original account" })
      ]);
    } finally {
      await datafn.switchContext({ namespace: namespace ?? "signed-out" });
    }
  });
});

describe("Saving a side note from its overview", () => {
  beforeEach(async () => {
    mutate.mockReset().mockResolvedValue({});
    await open(NOTE_ID, NodeType.NODULAR_MARKDOWN);
  });

  function typeSideNote(text: string) {
    noteTitle.props.onChange?.(new CustomEvent("change", { detail: text }));
  }

  it("opens the full pane only after the latest text is saved", async () => {
    let finish = () => {};
    mutate.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({});
    }));
    showOverview();
    const switchPanel = vi.spyOn(store, "switchPanel").mockImplementation(() => {});
    const expand = () => fireEvent.click(screen.getByTestId("overview-side-note-expand"));
    typeSideNote("First");
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1), { timeout: 2000 });
    typeSideNote("First plus latest");
    await expand();
    try {
      expect(switchPanel).not.toHaveBeenCalled();
    } finally {
      finish();
    }
    await waitFor(() => expect(switchPanel).toHaveBeenCalledWith(ResourcePanelType.SIDENOTES));
    expect(store.get().notes).toBe("First plus latest");
    switchPanel.mockRestore();
  });

  it("keeps the overview open when expanding cannot save the draft", async () => {
    mutate.mockRejectedValueOnce(new Error("Test save refused"));
    const toast = vi.spyOn(toasts, "error").mockImplementation(() => {});
    const switchPanel = vi.spyOn(store, "switchPanel").mockImplementation(() => {});
    showOverview();
    typeSideNote("Keep these words");
    await fireEvent.click(screen.getByTestId("overview-side-note-expand"));
    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(switchPanel).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("Couldn't save side note");
    switchPanel.mockRestore();
    toast.mockRestore();
  });

  it.each(["expand", "Duplicate"])("stays in the overview when %s gets a refused side note", async (action) => {
    mutate.mockResolvedValueOnce({ ok: false });
    const toast = vi.spyOn(toasts, "error").mockImplementation(() => {});
    const switchPanel = vi.spyOn(store, "switchPanel").mockImplementation(() => {});
    const copy = vi.fn();
    showOverview();
    typeSideNote("Keep these words");
    try {
      if (action === "expand") {
        await fireEvent.click(screen.getByTestId("overview-side-note-expand"));
      } else {
        await new ResourceActions(store.get()).duplicate(copy)[0].callback?.();
        expect(copy).not.toHaveBeenCalled();
      }
      await waitFor(() => expect(toast).toHaveBeenCalledWith("Couldn't save side note"));
      expect(switchPanel).not.toHaveBeenCalled();
    } finally {
      switchPanel.mockRestore();
      toast.mockRestore();
    }
  });

  it("reports a refused draft and keeps the stored note when it becomes read-only", async () => {
    const toast = vi.spyOn(toasts, "error").mockImplementation(() => {});
    showOverview();
    typeSideNote("Typed before locking");
    store.update((node) => ({ ...node, isLocked: true }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Couldn't save side note"), { timeout: 2000 });
    expect(mutate).not.toHaveBeenCalled();
    expect(store.get().notes).toBeUndefined();
    toast.mockRestore();
  });
});
