import { render } from "@testing-library/svelte";
import { createRawSnippet, tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Product } from "@nucleum/client/config/product.type";
import SpaceSideNav from "@nucleum/features/spaces/SpaceSideNav.svelte";

type StartViewProps = { onNewPage?: () => void };

/** The product the app runs as, and the props each start view got. */
const mocks = vi.hoisted(() => ({
  product: "nucleum" as string,
  startViews: [] as StartViewProps[]
}));

vi.mock("@datafn/svelte", async () => {
  const { readable } = await import("svelte/store");
  return { toSvelteStore: () => readable({ loading: false, data: {} }) };
});
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { recordsByIdsSignal: () => undefined }
}));
vi.mock("@nucleum/shared-state/app-context/app.store", async () => {
  const { readable } = await import("svelte/store");
  return {
    appStore: readable({
      get product() {
        return mocks.product;
      }
    }),
    acquireDnDPage: () => () => undefined
  };
});
vi.mock("@nucleum/features/spaces/space.store", async () => {
  const { readable } = await import("svelte/store");
  return { ActiveSpaceStore: { resolve: () => readable({ items: [] }) } };
});
vi.mock("@nucleum/features/spaces/space.actions", () => ({
  confirmSpaceItemDelete: () => undefined
}));
vi.mock("@nucleum/features/spaces/space-heading-scroll", () => ({
  scrollToHeading: () => () => undefined
}));
vi.mock("@nucleum/features/spaces/SpaceNavItem.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/SpaceAddPanel.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/space-recents", () => ({
  readSpaceRecents: () => [],
  recordSpaceRecent: () => []
}));
vi.mock("@nucleum/features/spaces/SpaceStartView.svelte", () => ({
  default: (_anchor: Node, props: StartViewProps) => {
    mocks.startViews.push(props);
  }
}));
vi.mock("@nucleum/features/memory/capture/Capture.svelte", () => ({
  default: () => {}
}));
vi.mock("@nucleum/features/spaces/SpaceResourceRenderer.svelte", () => ({
  default: () => {}
}));

async function startViewFor(product: Product) {
  mocks.product = product;
  const target = document.body.appendChild(document.createElement("div"));
  const view = render(SpaceSideNav, {
    target,
    props: {
      spaceId: "space:s",
      focusChain: [],
      header: createRawSnippet(() => ({ render: () => "<div></div>" })),
      onFocusSpace: () => undefined
    }
  });
  for (let index = 0; index < 5; index++) await tick();
  const props = mocks.startViews.at(-1);
  view.unmount();
  target.remove();
  return props;
}

afterEach(() => {
  mocks.startViews = [];
});

describe("New page on a space's start view", () => {
  it("is offered where a space can hold pages", async () => {
    expect((await startViewFor(Product.NUCLEUM))?.onNewPage).toBeTypeOf(
      "function"
    );
  });

  it("is left out where a space can't hold pages", async () => {
    const props = await startViewFor(Product.POINTRON);
    expect(props).toBeDefined();
    expect(props?.onNewPage).toBeUndefined();
  });
});
