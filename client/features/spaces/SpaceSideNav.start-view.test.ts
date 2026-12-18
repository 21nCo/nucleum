import { render } from "@testing-library/svelte";
import { createRawSnippet, tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import SpaceSideNav from "@nucleum/features/spaces/SpaceSideNav.svelte";
import type { ISpaceNavContext } from "@nucleum/features/spaces/space-nav.type";
import type { ISpaceResourceNavItem } from "@nucleum/features/spaces/space.type";

type RendererProps = {
  resourceId?: string;
  onClose?: () => void;
  isStartView?: boolean;
};

/**
 * Props each mounted side nav passed, with the node it rendered at. The start
 * view records an entry marked as the start view, without a resource.
 */
const mocks = vi.hoisted(() => ({
  renderers: [] as { anchor: Node; props: RendererProps }[],
  navs: [] as { anchor: Node; nav: ISpaceNavContext }[]
}));

vi.mock("@datafn/svelte", async () => {
  const { readable } = await import("svelte/store");
  return {
    toSvelteStore: () =>
      readable({
        loading: false,
        data: {
          "node:one": { id: "node:one", label: "One" },
          "node:two": { id: "node:two", label: "Two" }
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
  const items = ["one", "two"].map((name) => ({
    id: `item-${name}`,
    label: name,
    type: SpaceNavItemType.RESOURCE,
    resourceId: `node:${name}`,
    resourceType: Resource.node
  }));
  return { ActiveSpaceStore: { resolve: () => readable({ items }) } };
});
vi.mock("@nucleum/features/spaces/space.actions", () => ({
  confirmSpaceItemDelete: () => undefined
}));
vi.mock("@nucleum/features/spaces/space-heading-scroll", () => ({
  scrollToHeading: () => () => undefined
}));
vi.mock("@nucleum/features/spaces/SpaceNavItem.svelte", () => ({
  default: (anchor: Node, props: { nav: ISpaceNavContext }) => {
    mocks.navs.push({ anchor, nav: props.nav });
  }
}));
vi.mock("@nucleum/features/spaces/SpaceAddPanel.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/space-recents", () => ({
  readSpaceRecents: () => [],
  recordSpaceRecent: () => []
}));
vi.mock("@nucleum/features/spaces/SpaceStartView.svelte", () => ({
  default: (anchor: Node) => {
    mocks.renderers.push({ anchor, props: { isStartView: true } });
  }
}));
vi.mock("@nucleum/features/memory/capture/Capture.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/SpaceResourceRenderer.svelte", () => ({
  default: (anchor: Node, props: RendererProps) => {
    mocks.renderers.push({ anchor, props });
  }
}));

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

async function mountSpace(spaceId = "space:s", isEmbedded = false) {
  const target = document.body.appendChild(document.createElement("div"));
  const view = render(SpaceSideNav, {
    target,
    props: {
      spaceId,
      focusChain: [],
      isEmbedded,
      header: createRawSnippet(() => ({ render: () => "<div></div>" })),
      onFocusSpace: () => undefined
    }
  });
  await settle();
  const within = <T extends { anchor: Node }>(list: T[]) => {
    const entry = list.filter((item) => target.contains(item.anchor)).pop();
    if (!entry) throw new Error("Nothing is mounted in this side nav");
    return entry;
  };
  return {
    unmount: () => {
      view.unmount();
      target.remove();
    },
    /** The resource this side nav shows. */
    shown: () => within(mocks.renderers).props.resourceId,
    /** Whether this side nav shows its start view. */
    isOnStartView: () => !!within(mocks.renderers).props.isStartView,
    close: async () => {
      const onClose = within(mocks.renderers).props.onClose;
      if (!onClose) throw new Error("The shown item has no close");
      onClose();
      await settle();
    },
    open: async (item: ISpaceResourceNavItem) => {
      within(mocks.navs).nav.onOpen(item);
      await settle();
    }
  };
}

const itemTwo = {
  id: "item-two",
  label: "two",
  type: "resource",
  resourceId: "node:two",
  resourceType: "node"
} as unknown as ISpaceResourceNavItem;

afterEach(() => {
  mocks.renderers = [];
  mocks.navs = [];
});

describe("closing the item open in a space", () => {
  it("returns to the start view and opens no other item on its own", async () => {
    const space = await mountSpace();
    expect(space.isOnStartView()).toBe(true);
    await space.open(itemTwo);
    expect(space.shown()).toBe("node:two");

    await space.close();
    expect(space.isOnStartView()).toBe(true);
    expect(space.shown()).toBeUndefined();
  });
});

describe("reopening a space", () => {
  it("opens on the start view even when an item was open before", async () => {
    const first = await mountSpace();
    await first.open(itemTwo);
    expect(first.shown()).toBe("node:two");
    first.unmount();

    const reopened = await mountSpace();
    expect(reopened.isOnStartView()).toBe(true);
    expect(reopened.shown()).toBeUndefined();
  });

  it("opens the embedded side nav on the start view too", async () => {
    const embedded = await mountSpace("space:s", true);
    await embedded.open(itemTwo);
    embedded.unmount();

    const reopened = await mountSpace("space:s", true);
    expect(reopened.isOnStartView()).toBe(true);
    expect(reopened.shown()).toBeUndefined();
  });
});
