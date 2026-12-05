import { render } from "@testing-library/svelte";
import { createRawSnippet, tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import SpaceSideNav from "@nucleum/features/spaces/SpaceSideNav.svelte";
import {
  BASE_CONTEXT_ZONE_PANE,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";
import type { ISpaceNavContext } from "@nucleum/features/spaces/space-nav.type";

type RendererProps = { resourceId?: string };

/** The props the side nav passed to its rows and its content panel. */
const mocks = vi.hoisted(() => ({
  renderers: [] as RendererProps[],
  rows: [] as { nav: ISpaceNavContext }[],
  addPanels: [] as { onCreateNode: () => void }[],
  captures: [] as { onSaved: (nodes: { id: string }[]) => void }[],
  added: [] as { resourceId: string; parentId?: string }[],
  pendingAdd: undefined as Promise<void> | undefined,
  focused: [] as string[]
}));

const NAMES = ["zero", "one", "new"];

vi.mock("@datafn/svelte", async () => {
  const { readable } = await import("svelte/store");
  return {
    toSvelteStore: () =>
      readable({
        loading: false,
        data: {
          ...Object.fromEntries(
            NAMES.map((name) => [
              `node:${name}`,
              { id: `node:${name}`, label: name }
            ])
          ),
          "space:child": { id: "space:child", label: "child" }
        }
      })
  };
});
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { recordsByIdsSignal: () => undefined }
}));
vi.mock("@nucleum/shared-state/app-context/app.store", async () => {
  const { readable } = await import("svelte/store");
  const { Product } = await import("@nucleum/client/config/product.type");
  return {
    appStore: readable({ product: Product.MEMOTRON }),
    acquireDnDPage: () => () => undefined
  };
});
vi.mock("@nucleum/features/spaces/space.store", async () => {
  const { readable } = await import("svelte/store");
  const { SpaceNavItemType } =
    await import("@nucleum/features/spaces/space.type");
  const { Resource } = await import("@nucleum/datafn/resource.enum");
  const resource = (name: string) => ({
    id: `item-${name}`,
    label: name,
    type: SpaceNavItemType.RESOURCE,
    resourceId: `node:${name}`,
    resourceType: Resource.node
  });
  const items = [
    resource("zero"),
    {
      id: "section-a",
      label: "Section",
      type: SpaceNavItemType.SECTION,
      children: [resource("one")]
    },
    resource("new"),
    {
      id: "item-child",
      label: "child",
      type: SpaceNavItemType.RESOURCE,
      resourceId: "space:child",
      resourceType: Resource.space
    }
  ];
  const state = readable({ items, isInEditMode: true });
  return {
    ActiveSpaceStore: {
      resolve: () => ({
        subscribe: state.subscribe,
        readItems: () => items,
        addResource: async (input: { resourceId: string; parentId?: string }) => {
          mocks.added.push(input);
          await mocks.pendingAdd;
          return "item-new";
        }
      })
    }
  };
});
vi.mock("@nucleum/features/spaces/space.actions", () => ({
  confirmSpaceItemDelete: () => undefined
}));
vi.mock("@nucleum/features/spaces/space-heading-scroll", () => ({
  scrollToHeading: () => () => undefined
}));
vi.mock("@nucleum/features/spaces/SpaceNavItem.svelte", () => ({
  default: (_anchor: Node, props: { nav: ISpaceNavContext }) => {
    mocks.rows.push(props);
  }
}));
vi.mock("@nucleum/features/spaces/SpaceAddPanel.svelte", () => ({
  default: (_anchor: Node, props: { onCreateNode: () => void }) => {
    mocks.addPanels.push(props);
  }
}));
vi.mock("@nucleum/features/spaces/space-recents", () => ({
  readSpaceRecents: () => [],
  recordSpaceRecent: () => []
}));
vi.mock("@nucleum/features/spaces/SpaceStartView.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/memory/capture/Capture.svelte", () => ({
  default: (
    _anchor: Node,
    props: { onSaved: (nodes: { id: string }[]) => void }
  ) => {
    mocks.captures.push({ onSaved: props.onSaved });
  }
}));
vi.mock("@nucleum/features/spaces/SpaceResourceRenderer.svelte", () => ({
  default: (_anchor: Node, props: RendererProps) => {
    mocks.renderers.push(props);
  }
}));

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

async function mountSpace() {
  const target = document.body.appendChild(document.createElement("div"));
  const view = render(SpaceSideNav, {
    target,
    props: {
      spaceId: "space:capture",
      focusChain: [],
      header: createRawSnippet(() => ({ render: () => "<div></div>" })),
      onFocusSpace: (id: string) => mocks.focused.push(id)
    }
  });
  await settle();
  return {
    nav: () => mocks.rows.at(-1)!.nav,
    shown: () => mocks.renderers.at(-1)?.resourceId,
    unmount: () => {
      view.unmount();
      target.remove();
    }
  };
}

afterEach(() => {
  mocks.renderers = [];
  mocks.rows = [];
  mocks.addPanels = [];
  mocks.captures = [];
  mocks.added = [];
  mocks.pendingAdd = undefined;
  mocks.focused = [];
});

describe("Capture in a space's section", () => {
  it("adds a note saved after the user moved on to the section it was opened for", async () => {
    const space = await mountSpace();
    space.nav().onSelectSection("section-a");
    await settle();
    mocks.addPanels.at(-1)!.onCreateNode();
    await settle();
    const capture = mocks.captures.at(-1)!;
    expect(capture).toBeDefined();

    expect(space.nav().activeItemId).toBeNull();
    space.nav().onOpen({
      id: "item-zero",
      label: "zero",
      type: "resource",
      resourceId: "node:zero",
      resourceType: "node"
    } as Parameters<ISpaceNavContext["onOpen"]>[0]);
    await settle();
    expect(space.shown()).toBe("node:zero");

    capture.onSaved([{ id: "node:new" }]);
    await settle();
    expect(mocks.added).toEqual([
      expect.objectContaining({ resourceId: "node:new", parentId: "section-a" })
    ]);
    expect(space.nav().activeItemId).toBe("item-zero");
    expect(space.shown()).toBe("node:zero");
    space.unmount();
  });

  it("opens the saved note when its Capture is still the one shown", async () => {
    const space = await mountSpace();
    space.nav().onSelectSection("section-a");
    await settle();
    mocks.addPanels.at(-1)!.onCreateNode();
    await settle();
    mocks.captures.at(-1)!.onSaved([{ id: "node:new" }]);
    await settle();
    expect(mocks.added).toEqual([
      expect.objectContaining({ resourceId: "node:new", parentId: "section-a" })
    ]);
    expect(space.nav().activeItemId).toBe("item-new");
    space.unmount();
  });

  it("does not open a saved note when the user moved on while it was added", async () => {
    const space = await mountSpace();
    let finishAdd = () => {};
    mocks.pendingAdd = new Promise<void>((resolve) => (finishAdd = resolve));
    mocks.addPanels.at(-1)!.onCreateNode();
    await settle();
    mocks.captures.at(-1)!.onSaved([{ id: "node:new" }]);
    await settle();
    space.nav().onOpen({
      id: "item-zero",
      label: "zero",
      type: "resource",
      resourceId: "node:zero",
      resourceType: "node"
    } as Parameters<ISpaceNavContext["onOpen"]>[0]);
    await settle();
    finishAdd();
    await settle();
    expect(mocks.added).toHaveLength(1);
    expect(space.nav().activeItemId).toBe("item-zero");
    space.unmount();
  });

  it("leaves Enter alone while Capture covers a sub space stepped onto", async () => {
    const release = contextZone.registerPane(BASE_CONTEXT_ZONE_PANE);
    const space = await mountSpace();
    for (let step = 0; step < 3; step++) {
      contextZone.stepSub(-1, { axis: "vertical", isModalOpen: false });
      await settle();
      if (space.nav().activeItemId === "item-child") break;
    }
    expect(space.nav().activeItemId).toBe("item-child");
    mocks.addPanels.at(-1)!.onCreateNode();
    await settle();
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true
      })
    );
    expect(mocks.focused).toEqual([]);
    space.unmount();
    release();
    contextZone.releasePane(BASE_CONTEXT_ZONE_PANE.id);
  });

  it("opens none of a batch's notes once the user moved on during the batch", async () => {
    const space = await mountSpace();
    let finishAdd = () => {};
    mocks.pendingAdd = new Promise<void>((resolve) => (finishAdd = resolve));
    mocks.addPanels.at(-1)!.onCreateNode();
    await settle();
    mocks.captures.at(-1)!.onSaved([{ id: "node:new" }, { id: "node:one" }]);
    await settle();
    space.nav().onOpen({
      id: "item-zero",
      label: "zero",
      type: "resource",
      resourceId: "node:zero",
      resourceType: "node"
    } as Parameters<ISpaceNavContext["onOpen"]>[0]);
    await settle();
    finishAdd();
    await settle();
    expect(mocks.added).toHaveLength(2);
    expect(space.nav().activeItemId).toBe("item-zero");
    space.unmount();
  });

  it("does not open a saved note after the user went elsewhere and came back", async () => {
    const space = await mountSpace();
    const open = (name: string) =>
      space.nav().onOpen({
        id: `item-${name}`,
        label: name,
        type: "resource",
        resourceId: `node:${name}`,
        resourceType: "node"
      } as Parameters<ISpaceNavContext["onOpen"]>[0]);
    open("zero");
    await settle();
    let finishAdd = () => {};
    mocks.pendingAdd = new Promise<void>((resolve) => (finishAdd = resolve));
    mocks.addPanels.at(-1)!.onCreateNode();
    await settle();
    mocks.captures.at(-1)!.onSaved([{ id: "node:new" }]);
    await settle();
    open("one");
    await settle();
    open("zero");
    await settle();
    finishAdd();
    await settle();
    expect(mocks.added).toHaveLength(1);
    expect(space.nav().activeItemId).toBe("item-zero");
    space.unmount();
  });
});
