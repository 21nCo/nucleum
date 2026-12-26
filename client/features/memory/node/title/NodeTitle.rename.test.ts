import "@tests/fixtures/match-media";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessMode, ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { startTitleRename } from "@nucleum/features/records/title-rename";
import { resolveTitleSaveQueue } from "@nucleum/features/records/title-save-queue";
import { finishEditMode } from "@nucleum/shared-state/resources/edit-mode-finish";
import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
import { ResourceActions } from "@nucleum/features/records/resource.actions";

const NODE_ID = "node:fake-image" as unknown as IRecordId;
const STORED = "Stored title";

const { mutate, inlineTitle } = vi.hoisted(() => ({
  mutate: vi.fn(async (_operation: Record<string, unknown>) => ({})),
  /** Props of the last inline editor shown, such as a note's own title. */
  inlineTitle: { props: {} as { content?: string } }
}));

vi.mock("@nucleum/datafn/datafn.store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nucleum/datafn/datafn.store")>();
  const node = {
    select: async () => ({
      id: "node:fake-image",
      contentType: NodeType.IMAGE,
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
    default: (_anchor: unknown, props: { content?: string }) => {
      inlineTitle.props = props;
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

describe("Renaming a media item in its title field", () => {
  let store: InstanceType<typeof ActiveNodeStore>;
  let release: () => void;

  beforeEach(async () => {
    mutate.mockReset().mockResolvedValue({});
    store = ActiveNodeStore.resolve(NODE_ID);
    release = ActiveNodeStore.retain(NODE_ID);
    await store.init({
      accessMode: AccessMode.PAGE,
      accessPoint: ResourceAccessPoint.SELF
    });
  });

  afterEach(() => {
    cleanup();
    release();
    vi.unstubAllGlobals();
  });

  const showTitlePanel = () =>
    render(MediaNodeCwTitlePanel, { props: { node: store } });
  const showOverview = () =>
    render(NodeDefaultRightPane, { props: { node: store } });
  type Shown = ReturnType<typeof showTitlePanel>;

  const field = (shown: Shown) =>
    shown.findByPlaceholderText("Enter title") as Promise<HTMLInputElement>;
  const type = async (shown: Shown, value: string) =>
    fireEvent.input(await field(shown), { target: { value } });
  const cancel = async (shown: Shown) =>
    fireEvent.click(await shown.findByRole("button", { name: "Cancel" }));
  const savedLabels = () =>
    mutate.mock.calls.map(
      ([operation]) => (operation.record as { label?: string }).label
    );

  it("restores the stored title on Cancel after the overview replaced the field", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Half typed");
    panel.unmount();

    const overview = showOverview() as unknown as Shown;
    expect((await field(overview)).value).toBe("Half typed");
    await cancel(overview);

    expect(store.get().label).toBe(STORED);
    expect(store.get().isInEditMode).toBe(false);
    expect(savedLabels()).not.toContain("Half typed");
  });

  it("restores the latest saved title when a field that stayed open renames again", async () => {
    const panel = showTitlePanel();
    startTitleRename(NODE_ID);
    await type(panel, "Second title");
    await fireEvent.click(await panel.findByRole("button", { name: "Save" }));
    expect(store.get().isInEditMode).toBe(false);

    startTitleRename(NODE_ID);
    await type(panel, "Third title");
    await cancel(panel);

    expect(store.get().label).toBe("Second title");
    expect(savedLabels()).not.toContain("Third title");
  });

  it("restores the stored title on Cancel after a save that failed", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Unsaved title");
    mutate.mockRejectedValueOnce(new Error("Fake failure"));
    const save = store.modify({ label: store.get().label });
    store.toggleEditMode(false);
    await expect(save).rejects.toThrow("Fake failure");
    expect(store.get().isInEditMode).toBe(true);
    panel.unmount();

    await cancel(showTitlePanel());
    expect(store.get().label).toBe(STORED);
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

  const close = () =>
    finishEditMode(NODE_ID.toString(), () => store.toggleEditMode(false));

  it("saves what was typed when edit mode is closed elsewhere", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Closed title");
    expect(store.get().label).toBe(STORED);

    await close();
    expect(savedLabels()).toEqual(["Closed title"]);
    expect(store.get()).toMatchObject({
      label: "Closed title",
      isInEditMode: false
    });
  });

  it("saves what was typed when the menu exits edit mode", async () => {
    startTitleRename(NODE_ID);
    await type(showTitlePanel(), "Closed title");
    store.toggleEditMode(false);
    await waitFor(() => expect(savedLabels()).toEqual(["Closed title"]));
    expect(store.get().label).toBe("Closed title");
  });

  it("stays open with what was typed when the save fails, and saves on a retry", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Retried title");
    mutate.mockRejectedValueOnce(new Error("Fake failure"));
    await close();
    expect(store.get()).toMatchObject({ label: STORED, isInEditMode: true });
    expect((await field(panel)).value).toBe("Retried title");

    await close();
    expect(savedLabels()).toEqual(["Retried title", "Retried title"]);
    expect(store.get()).toMatchObject({
      label: "Retried title",
      isInEditMode: false
    });
  });

  it("closes without a save when nothing was typed", async () => {
    startTitleRename(NODE_ID);
    await field(showTitlePanel());
    await close();
    expect(mutate).not.toHaveBeenCalled();
    expect(store.get().isInEditMode).toBe(false);
  });

  it("keeps the draft for retry when Exit edit mode from the menu fails to save", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Menu draft");
    const exit = () =>
      new ResourceActions(store.get()).edit(ResourceAccessPoint.SELF).callback!();

    mutate.mockRejectedValueOnce(new Error("Fake failure"));
    await exit();
    expect(store.get()).toMatchObject({ label: STORED, isInEditMode: true });
    expect((await field(panel)).value).toBe("Menu draft");

    await exit();
    expect(savedLabels()).toEqual(["Menu draft", "Menu draft"]);
    expect(store.get()).toMatchObject({ label: "Menu draft", isInEditMode: false });
  });

  it.each([false, true])("saves the shared draft from the second mounted field (overview first: %s)", async (overviewFirst) => {
    startTitleRename(NODE_ID);
    const mount = [showTitlePanel, showOverview];
    if (overviewFirst) mount.reverse();
    const [first, second] = mount.map((show) => within(show().container));
    const firstInput = await first.findByPlaceholderText<HTMLInputElement>("Enter title");
    await fireEvent.input(await second.findByPlaceholderText("Enter title"), {
      target: { value: "Shared draft" }
    });
    expect(firstInput.value).toBe(STORED);

    await close();
    expect(savedLabels()).toEqual(["Shared draft"]);
    expect(store.get()).toMatchObject({ label: "Shared draft", isInEditMode: false });
  });

  it.each([false, true])("leaves a reopened session alone after an old save settles (rejected: %s)", async (rejected) => {
    const panel = showTitlePanel();
    startTitleRename(NODE_ID);
    await type(panel, "First draft");
    let settleSave: (error?: Error) => void;
    const save = new Promise<Record<string, unknown>>((resolve, reject) => {
      settleSave = (error) => error ? reject(error) : resolve({});
    });
    mutate.mockReturnValueOnce(save);
    const closing = close();
    await waitFor(() => expect(savedLabels()).toEqual(["First draft"]));

    await cancel(panel);
    startTitleRename(NODE_ID);
    await type(panel, "Second draft");
    settleSave!(rejected ? new Error("Fake failure") : undefined);
    await closing;
    await waitFor(() => expect(savedLabels()).toEqual(["First draft", STORED]));
    expect(store.get().isInEditMode).toBe(true);
    expect((await field(panel)).value).toBe("Second draft");

    await close();
    expect(savedLabels()).toEqual(["First draft", STORED, "Second draft"]);
    expect(store.get().label).toBe("Second draft");
  });

  it.each([
    { firstSavePending: true, confirm: false },
    { firstSavePending: true, confirm: true },
    { firstSavePending: false, confirm: false },
    { firstSavePending: false, confirm: true }
  ])("keeps the restored title on reopen (first save pending: $firstSavePending, confirm: $confirm)", async ({
    firstSavePending,
    confirm
  }) => {
    const panel = showTitlePanel();
    startTitleRename(NODE_ID);
    await type(panel, "Cancelled title");
    let finishSave = () => {};
    let finishRestore = () => {};
    mutate
      .mockReturnValueOnce(new Promise((resolve) => {
        finishSave = () => resolve({});
      }))
      .mockReturnValueOnce(new Promise((resolve) => {
        finishRestore = () => resolve({});
      }));

    try {
      const closing = close();
      await waitFor(() => expect(savedLabels()).toEqual(["Cancelled title"]));
      await cancel(panel);
      if (!firstSavePending) {
        finishSave();
        await waitFor(() => expect(savedLabels()).toEqual(["Cancelled title", STORED]));
        expect(store.get().label).toBe("Cancelled title");
      }

      startTitleRename(NODE_ID);
      const input = await field(panel);
      const reopenedTitle = input.value;
      if (confirm) await fireEvent.keyDown(input, { key: "Enter" });
      else if (firstSavePending) await cancel(panel);

      finishSave();
      finishRestore();
      await closing;
      if (!confirm && !firstSavePending) {
        await waitFor(() => expect(store.get().label).toBe(STORED));
        await cancel(panel);
      }
      await waitFor(() => {
        expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false });
        expect(savedLabels()).toEqual(["Cancelled title", STORED]);
      });
      expect(reopenedTitle).toBe(STORED);
    } finally {
      finishSave();
      finishRestore();
    }
  });

  it("ignores the menu's Enter release and saves when Enter is pressed in the title", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    const input = await field(panel);
    await fireEvent.keyUp(input, { key: "Enter" });
    expect(store.get().isInEditMode).toBe(true);
    await type(panel, "Keyboard title");

    await fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    expect(savedLabels()).toEqual(["Keyboard title"]);
  });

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
    }) as unknown as Shown;

  it("saves what was typed on Enter after the top bar title replaced the field", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Moved title");
    panel.unmount();

    const input = await field(showTopBarTitle());
    await waitFor(() => expect(input.value).toBe("Moved title"));
    await fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    expect(savedLabels()).toEqual(["Moved title"]);
    expect(store.get().label).toBe("Moved title");
  });

  it("keeps the stored title on Cancel after the top bar title replaced the field", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Moved title");
    panel.unmount();

    await cancel(showTopBarTitle());
    expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false });
    expect(mutate).not.toHaveBeenCalled();
  });

  it("restores the stored title on Cancel in the top bar while the field's save is pending", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Moved title");
    let finishSave = () => {};
    mutate.mockReturnValueOnce(
      new Promise((resolve) => {
        finishSave = () => resolve({});
      })
    );
    const closing = close();
    await waitFor(() => expect(savedLabels()).toEqual(["Moved title"]));
    panel.unmount();

    const topBar = showTopBarTitle();
    await waitFor(async () =>
      expect((await field(topBar)).value).toBe("Moved title")
    );
    await cancel(topBar);
    finishSave();
    await closing;
    await waitFor(() => expect(savedLabels()).toEqual(["Moved title", STORED]));
    await waitFor(() =>
      expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false })
    );
  });

  it.each(["Enter", "Save"])("sends the shown title on %s after a restore failed in a reopened field", async (confirm) => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Cancelled title");
    await store.saveTitle("Cancelled title");
    let failRestore = () => {};
    mutate.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        failRestore = () => reject(new Error("Fake failure"));
      })
    );
    await cancel(panel);
    startTitleRename(NODE_ID);
    const input = await field(panel);
    expect(input.value).toBe(STORED);
    failRestore();
    await vi.waitFor(() =>
      expect(resolveTitleSaveQueue(NODE_ID.toString()).resolveLatestSave()).toBeUndefined()
    );
    expect(store.get().label).toBe("Cancelled title");
    expect(input.value).toBe(STORED);

    if (confirm === "Enter") await fireEvent.keyDown(input, { key: "Enter" });
    else await fireEvent.click(await panel.findByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false })
    );
    expect(savedLabels()).toEqual(["Cancelled title", STORED, STORED]);
  });

  it("drops what was typed in the body field on Cancel in the top bar beside it", async () => {
    startTitleRename(NODE_ID);
    const topBar = within(showTopBarTitle().container);
    const panel = showTitlePanel();
    await fireEvent.input(
      await within(panel.container).findByPlaceholderText("Enter title"),
      { target: { value: "Discarded title" } }
    );
    await fireEvent.click(await topBar.findByRole("button", { name: "Cancel" }));
    expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false });
    expect(mutate).not.toHaveBeenCalled();
  });

  it("opens the field again with what was typed when saving it after the menu's exit fails", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Kept title");
    mutate.mockRejectedValueOnce(new Error("Fake failure"));
    store.toggleEditMode(false);
    await waitFor(() => expect(store.get().isInEditMode).toBe(true));
    expect((await field(panel)).value).toBe("Kept title");
    expect(store.get().label).toBe(STORED);

    await close();
    expect(store.get()).toMatchObject({ label: "Kept title", isInEditMode: false });
  });

  /** Makes the next save wait until it is settled. */
  const holdSave = () => {
    let settle = (_fails?: boolean) => {};
    mutate.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        settle = (fails) => (fails ? reject(new Error("Fake failure")) : resolve({}));
      })
    );
    return (fails?: boolean) => settle(fails);
  };
  const savesSettled = () =>
    vi.waitFor(() =>
      expect(resolveTitleSaveQueue(NODE_ID.toString()).resolveLatestSave()).toBeUndefined()
    );

  it.each([false, true])("keeps a second title typed while the one left by the menu's exit is saved (it fails: %s)", async (fails) => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "First title");
    const settle = holdSave();
    store.toggleEditMode(false);
    await waitFor(() => expect(savedLabels()).toEqual(["First title"]));
    startTitleRename(NODE_ID);
    await type(panel, "Second title");
    settle(fails);
    await savesSettled();
    expect(store.get().isInEditMode).toBe(true);
    expect((await field(panel)).value).toBe("Second title");

    await close();
    expect(savedLabels()).toEqual(["First title", "Second title"]);
    expect(store.get().label).toBe("Second title");
  });

  it.each([false, true])("opens the title again with the original when restoring it on Cancel fails (top bar: %s)", async (isTopBar) => {
    startTitleRename(NODE_ID);
    let shown = showTitlePanel();
    await type(shown, "Cancelled title");
    await store.saveTitle("Cancelled title");
    if (isTopBar) {
      shown.unmount();
      shown = showTopBarTitle();
      await field(shown);
    }
    mutate.mockRejectedValueOnce(new Error("Fake failure"));
    await cancel(shown);
    await savesSettled();
    await waitFor(() => expect(store.get().isInEditMode).toBe(true));
    const input = await field(shown);
    await waitFor(() => expect(input.value).toBe(STORED));

    await fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false })
    );
    expect(savedLabels()).toEqual(["Cancelled title", STORED, STORED]);
  });

  it("opens the field again when edit mode closes directly during a save of the same title that fails", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Kept title");
    const settle = holdSave();
    const closing = close();
    await waitFor(() => expect(savedLabels()).toEqual(["Kept title"]));
    mutate.mockRejectedValueOnce(new Error("Fake failure"));
    store.toggleEditMode(false);
    settle(true);
    await closing;
    await waitFor(() => expect(store.get().isInEditMode).toBe(true));
    expect(store.get().label).toBe(STORED);
    expect((await field(panel)).value).toBe("Kept title");

    await close();
    expect(store.get()).toMatchObject({ label: "Kept title", isInEditMode: false });
  });

  /** Moves a title typed in the body field to the top bar and back again. */
  const moveToTopBarAndBack = async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Moved title");
    panel.unmount();
    const topBar = showTopBarTitle();
    await waitFor(async () => expect((await field(topBar)).value).toBe("Moved title"));
    topBar.unmount();
    return showTitlePanel();
  };

  it("keeps a title typed after the top bar handed the field back when the earlier save fails", async () => {
    const settle = holdSave();
    const panel = await moveToTopBarAndBack();
    expect(savedLabels()).toEqual(["Moved title"]);
    await type(panel, "Newer title");
    settle(true);
    await savesSettled();
    expect((await field(panel)).value).toBe("Newer title");

    await close();
    expect(store.get()).toMatchObject({ label: "Newer title", isInEditMode: false });
  });

  it("restores the original title on Cancel after the title moved to the top bar twice", async () => {
    const panel = await moveToTopBarAndBack();
    expect((await field(panel)).value).toBe("Moved title");
    panel.unmount();
    const topBar = showTopBarTitle();
    await waitFor(async () => expect((await field(topBar)).value).toBe("Moved title"));
    await cancel(topBar);
    await savesSettled();
    await waitFor(() =>
      expect(store.get()).toMatchObject({ label: STORED, isInEditMode: false })
    );
    expect(savedLabels()).toEqual(["Moved title", STORED]);
  });

  it.each([
    { how: "Enter", fails: true },
    { how: "Cancel", fails: true },
    { how: "Enter", fails: false }
  ])("shows the original title in a top bar opened again during its restore (restore fails: $fails, then $how)", async ({ how, fails }) => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Cancelled title");
    await store.saveTitle("Cancelled title");
    panel.unmount();
    const topBar = showTopBarTitle();
    await field(topBar);
    const settle = holdSave();
    await cancel(topBar);
    startTitleRename(NODE_ID);
    const input = await field(topBar);
    await waitFor(() => expect(input.value).toBe(STORED));
    settle(fails);
    await savesSettled();
    expect(input.value).toBe(STORED);
    if (!fails) await store.modify({ label: "Title from elsewhere" });

    if (how === "Enter") await fireEvent.keyDown(input, { key: "Enter" });
    else await cancel(topBar);
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    await savesSettled();
    await waitFor(() =>
      expect(store.get().label).toBe(fails ? STORED : "Title from elsewhere")
    );
  });

  /** Shows the note with its own title and types `value` there. */
  const typeInNote = (value: string) => {
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      disconnect() {}
    });
    const note = render(NonMediaNode, { props: { node: store } });
    inlineTitle.props.content = value;
    return note;
  };

  it.each(["Enter", "Cancel", "Cancel in the field"])("keeps a title changed in the note itself over one left in the overview (then %s)", async (how) => {
    startTitleRename(NODE_ID);
    const overview = showOverview() as unknown as Shown;
    await type(overview, "Left title");
    overview.unmount();
    const note = typeInNote("Note title");
    await store.modify({ label: "Note title" });
    note.unmount();

    const isField = how === "Cancel in the field";
    const shown = isField ? (showOverview() as unknown as Shown) : showTopBarTitle();
    const input = await field(shown);
    await waitFor(() => expect(input.value).toBe("Note title"));
    if (how === "Enter") await fireEvent.keyDown(input, { key: "Enter" });
    else await cancel(shown);
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    await savesSettled();
    expect(store.get().label).toBe("Note title");
    expect(savedLabels()).toEqual(["Note title"]);
  });

  /** Shows the top bar title with a typed title it took over, and the overview beside it. */
  const showTopBarBesideOverview = async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "First title");
    panel.unmount();
    const topBar = showTopBarTitle();
    const topBarInput = await within(topBar.container).findByPlaceholderText<HTMLInputElement>("Enter title");
    await waitFor(() => expect(topBarInput.value).toBe("First title"));
    const overview = showOverview();
    const input = await within(overview.container).findByPlaceholderText<HTMLInputElement>("Enter title");
    return { topBar, topBarInput, input };
  };

  it("keeps a title typed in the overview when the top bar title beside it goes away", async () => {
    const { topBar, input } = await showTopBarBesideOverview();
    await fireEvent.input(input, { target: { value: "Second title" } });
    topBar.unmount();
    await close();
    await savesSettled();
    expect(store.get()).toMatchObject({ label: "Second title", isInEditMode: false });
  });

  it("keeps a title typed in the overview after the top bar title failed to save, when edit mode closes", async () => {
    mutate.mockRejectedValueOnce(new Error("Fake failure"));
    const { input } = await showTopBarBesideOverview();
    await waitFor(() => expect(savedLabels()).toEqual(["First title"]));
    await savesSettled();
    expect(store.get().label).toBe(STORED);
    await fireEvent.input(input, { target: { value: "Second title" } });
    store.toggleEditMode(false);
    await waitFor(() => expect(store.get().label).toBe("Second title"));
    await savesSettled();
    expect(savedLabels().at(-1)).toBe("Second title");
    expect(store.get()).toMatchObject({ label: "Second title", isInEditMode: false });
  });

  it.each(["removed", "closed"])("keeps a title typed in the top bar after one in the overview (top bar %s)", async (how) => {
    const { topBar, topBarInput, input } = await showTopBarBesideOverview();
    await fireEvent.input(input, { target: { value: "Second title" } });
    await fireEvent.input(topBarInput, { target: { value: "Third title" } });
    if (how === "removed") topBar.unmount();
    store.toggleEditMode(false);
    await waitFor(() => expect(store.get().label).toBe("Third title"));
    await savesSettled();
    expect(savedLabels().at(-1)).toBe("Third title");
  });

  it.each([
    { how: "Enter", fails: false },
    { how: "Cancel", fails: false },
    { how: "removed", fails: false },
    { how: "closed", fails: false },
    { how: "removed", fails: true },
    { how: "closed", fails: true }
  ])("keeps a title changed in the note itself while the top bar title is open (top bar save fails: $fails, then $how)", async ({ how, fails }) => {
    if (fails) mutate.mockRejectedValueOnce(new Error("Fake failure"));
    const { topBar, topBarInput } = await showTopBarBesideOverview();
    await waitFor(() => expect(savedLabels()).toEqual(["First title"]));
    await savesSettled();
    typeInNote("Note title");
    await store.modify({ label: "Note title" });
    await waitFor(() => expect(topBarInput.value).toBe("Note title"));

    if (how === "Enter") await fireEvent.keyDown(topBarInput, { key: "Enter" });
    else if (how === "Cancel") await fireEvent.keyDown(topBarInput, { key: "Escape" });
    else if (how === "removed") topBar.unmount();
    store.toggleEditMode(false);
    await waitFor(() => expect(store.get().isInEditMode).toBe(false));
    await savesSettled();
    expect(store.get().label).toBe("Note title");
    expect(savedLabels()).toEqual(["First title", "Note title"]);
  });

  it("keeps a title typed in the note itself while an earlier title is being saved", async () => {
    startTitleRename(NODE_ID);
    const settle = holdSave();
    const save = store.saveTitle("First title");
    await waitFor(() => expect(savedLabels()).toEqual(["First title"]));
    typeInNote("Note title");
    settle();
    await save;
    expect(store.get().label).toBe("Note title");
  });

  it.each([false, true])("keeps a title typed in the note itself over older titles waiting to be saved (rename cancelled: %s)", async (isCancelled) => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "First title");
    const settle = holdSave();
    const closing = close();
    await waitFor(() => expect(savedLabels()).toEqual(["First title"]));
    if (isCancelled) await cancel(panel);
    else {
      await type(panel, "Second title");
      store.toggleEditMode(false);
    }
    panel.unmount();
    typeInNote("Note title");
    settle();
    await closing;
    await savesSettled();
    expect(store.get().label).toBe("Note title");
    expect(savedLabels()).toEqual(["First title"]);
  });

  it("keeps a title typed in the overview when the restore that ran as the top bar opened fails", async () => {
    startTitleRename(NODE_ID);
    const panel = showTitlePanel();
    await type(panel, "Cancelled title");
    await store.saveTitle("Cancelled title");
    const settle = holdSave();
    await cancel(panel);
    panel.unmount();
    startTitleRename(NODE_ID);
    const topBar = showTopBarTitle();
    const topBarInput = await within(topBar.container).findByPlaceholderText("Enter title");
    const overview = showOverview();
    const input = await within(overview.container).findByPlaceholderText("Enter title");
    await fireEvent.input(topBarInput, { target: { value: "First title" } });
    await fireEvent.input(input, { target: { value: "Second title" } });
    settle(true);
    await savesSettled();
    overview.unmount();
    topBar.unmount();
    store.toggleEditMode(false);
    await savesSettled();
    await waitFor(() => expect(store.get().label).toBe("Second title"));
    expect(savedLabels().at(-1)).toBe("Second title");
  });
});
