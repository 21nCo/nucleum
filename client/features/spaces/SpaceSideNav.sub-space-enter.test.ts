import { render } from "@testing-library/svelte";
import { createRawSnippet, tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SpaceSideNav from "@nucleum/features/spaces/SpaceSideNav.svelte";
import {
  BASE_CONTEXT_ZONE_PANE,
  ContextZoneLayer,
  contextZone,
  type ContextZonePane
} from "@nucleum/shell/topNav/contextZone/context-zone";
import type { ISpaceNavContext } from "@nucleum/features/spaces/space-nav.type";

type RendererProps = { resourceId?: string };

/** The props the side nav passed to its rows and its content panel. */
const mocks = vi.hoisted(() => ({
  renderers: [] as RendererProps[],
  rows: [] as { nav: ISpaceNavContext }[]
}));


vi.mock("@datafn/svelte", async () => {
  const { readable } = await import("svelte/store");
  return {
    toSvelteStore: () =>
      readable({
        loading: false,
        data: {
          "node:note": { id: "node:note", label: "note" },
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
  const items = [
    {
      id: "item-note",
      label: "note",
      type: SpaceNavItemType.RESOURCE,
      resourceId: "node:note",
      resourceType: Resource.node
    },
    {
      id: "item-child",
      label: "child",
      type: SpaceNavItemType.RESOURCE,
      resourceId: "space:child",
      resourceType: Resource.space
    }
  ];
  return { ActiveSpaceStore: { resolve: () => readable({ items }) } };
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
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/space-recents", () => ({
  readSpaceRecents: () => [],
  recordSpaceRecent: () => []
}));
vi.mock("@nucleum/features/spaces/SpaceStartView.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/memory/capture/Capture.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/SpaceResourceRenderer.svelte", () => ({
  default: (_anchor: Node, props: RendererProps) => {
    mocks.renderers.push(props);
  }
}));

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

const SPLIT_PANE: ContextZonePane = {
  id: "beside-base",
  layer: ContextZoneLayer.BESIDE_BASE
};

let release: (() => void)[] = [];

/** Mounts the space and steps onto its sub space, past the note above it. */
async function mountOnSubSpace() {
  const focused: string[] = [];
  const target = document.body.appendChild(document.createElement("div"));
  const view = render(SpaceSideNav, {
    target,
    props: {
      spaceId: "space:keys",
      focusChain: [],
      header: createRawSnippet(() => ({ render: () => "<div></div>" })),
      onFocusSpace: (id: string) => focused.push(id)
    }
  });
  release.push(() => {
    view.unmount();
    target.remove();
  });
  await settle();
  for (const delta of [1, 1]) {
    contextZone.stepSub(delta, { axis: "vertical", isModalOpen: false });
    await settle();
  }
  expect(mocks.rows.at(-1)!.nav.activeItemId).toBe("item-child");
  return { focused };
}

function pressEnter(
  target: EventTarget = document.body,
  init: KeyboardEventInit = {}
) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...init
  });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  release.push(contextZone.registerPane(BASE_CONTEXT_ZONE_PANE));
});

afterEach(() => {
  release.reverse().forEach((run) => run());
  release = [];
  contextZone.releasePane(SPLIT_PANE.id);
  contextZone.releasePane(BASE_CONTEXT_ZONE_PANE.id);
  mocks.renderers = [];
  mocks.rows = [];
  document.body.innerHTML = "";
});

describe("Enter on a sub space stepped onto in a space's side nav", () => {
  it("opens the sub space from the page", async () => {
    const space = await mountOnSubSpace();
    expect(pressEnter().defaultPrevented).toBe(true);
    expect(space.focused).toEqual(["space:child"]);
  });

  it("leaves Enter to a modal in front of the space", async () => {
    const space = await mountOnSubSpace();
    const modal = document.body.appendChild(document.createElement("div"));
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    expect(pressEnter(modal).defaultPrevented).toBe(false);
    expect(pressEnter().defaultPrevented).toBe(false);
    expect(space.focused).toEqual([]);
  });

  it("does nothing while the user works in another pane", async () => {
    const space = await mountOnSubSpace();
    release.push(contextZone.registerPane(SPLIT_PANE));
    contextZone.activatePane(SPLIT_PANE.id);
    pressEnter();
    expect(space.focused).toEqual([]);

    contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);
    pressEnter();
    expect(space.focused).toEqual(["space:child"]);
  });

  it("leaves Enter to links and options, and ignores a held key", async () => {
    const space = await mountOnSubSpace();
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "#elsewhere";
    const option = document.body.appendChild(document.createElement("div"));
    option.setAttribute("role", "option");
    option.tabIndex = 0;
    pressEnter(link);
    pressEnter(option);
    pressEnter(document.body, { repeat: true });
    expect(space.focused).toEqual([]);
  });

  it("lets go of a row button that kept focus when stepping", async () => {
    const space = await mountOnSubSpace();
    const sidenav = document.querySelector("[data-testid='space-sidenav']")!;
    const row = sidenav.appendChild(document.createElement("button"));
    row.focus();
    expect(document.activeElement).toBe(row);
    contextZone.stepSub(-1, { axis: "vertical", isModalOpen: false });
    await settle();
    expect(document.activeElement).not.toBe(row);
    contextZone.stepSub(1, { axis: "vertical", isModalOpen: false });
    await settle();
    pressEnter();
    expect(space.focused).toEqual(["space:child"]);
  });
});
