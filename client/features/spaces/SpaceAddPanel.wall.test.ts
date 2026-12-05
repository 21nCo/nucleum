import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

type MenuItem = { value: string; callback: () => Promise<void> };
type MenuGroup = { group: string; items: MenuItem[] };

const mocks = vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
  return {
    resolveMenu: undefined as undefined | (() => MenuGroup[]),
    created: [] as string[]
  };
});

vi.mock("@21n/ui/actions/popover.action", () => ({
  popover: (
    _node: HTMLElement,
    params: { componentProps?: { menuResolver?: () => MenuGroup[] } }
  ) => {
    if (params.componentProps?.menuResolver) {
      mocks.resolveMenu = params.componentProps.menuResolver;
    }
    return { update: () => undefined, destroy: () => undefined };
  }
}));
vi.mock("@nucleum/features/spaces/SpaceItemPicker.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@nucleum/features/spaces/space-item-create", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@nucleum/features/spaces/space-item-create")
    >();
  return {
    ...actual,
    createSpaceItemRecord: vi.fn(async (resource: string) => {
      mocks.created.push(resource);
      return `${resource}:new`;
    })
  };
});

import SpaceAddPanel from "@nucleum/features/spaces/SpaceAddPanel.svelte";
import { Product } from "@nucleum/client/config/product.type";
import { Resource } from "@nucleum/datafn/resource.enum";

afterEach(() => {
  cleanup();
  mocks.resolveMenu = undefined;
  mocks.created = [];
});

describe("SpaceAddPanel without Capture or dividers, as on the wall", () => {
  it("creates a new node directly and offers no Divider", async () => {
    const selected: string[] = [];
    render(SpaceAddPanel, {
      props: {
        product: Product.NUCLEUM,
        spaceId: "space:wall",
        focusChain: [],
        items: [],
        hint: "Select a section title to add items into it.",
        onClearTarget: () => undefined,
        onSelect: (record: { id: string }) => void selected.push(record.id),
        onAddSection: () => undefined
      }
    });
    await tick();
    const menu = mocks.resolveMenu!();
    const organize = menu.find((group) => group.group === "organize")!;
    expect(organize.items.map((item) => item.value)).toEqual(["section"]);

    const create = menu.find((group) => group.group === "create")!;
    const newNode = create.items.find((item) => item.value === Resource.node)!;
    await newNode.callback();
    await tick();
    expect(mocks.created).toEqual([Resource.node]);
    expect(selected).toEqual([`${Resource.node}:new`]);
  });
});
