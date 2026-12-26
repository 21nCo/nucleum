import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { startTitleRename } from "@nucleum/features/records/title-rename";
import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";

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

  it("restores the stored title on Cancel after the overview replaced the field", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Half typed");
    panel.unmount();

    const overview = showOverview();
    expect((await field(overview)).value).toBe("Half typed");
    await press("Cancel");

    expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false });
    expect(savedLabels()).not.toContain("Half typed");
  });

  it("restores the latest saved title when a field that stayed open renames again", async () => {
    const panel = showTitlePanel();
    startTitleRename(NODE_ID);
    await type(panel, "Second title");
    await press("Save");
    expect(store.get().isInEditMode).toBe(false);

    startTitleRename(NODE_ID);
    await type(panel, "Third title");
    await press("Cancel");

    expect(store.get().label).toBe("Second title");
    expect(savedLabels()).not.toContain("Third title");
  });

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
});
