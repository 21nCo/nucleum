import { cleanup, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { property: { mutate: vi.fn() } }
}));
vi.mock("@nucleum/features/collections/properties/PropertyItem.svelte", () => ({
  default: () => {}
}));
vi.mock("@21n/ui/actions/hover.action", () => ({
  hoverable: (
    _node: HTMLElement,
    params: { onHover: (value: boolean) => void }
  ) => {
    params.onHover(true);
    return { update: () => undefined, destroy: () => undefined };
  }
}));
vi.mock("@21n/ui/actions/popover.action", () => ({
  popover: () => ({ update: () => undefined, destroy: () => undefined }),
  tooltip: () => ({ update: () => undefined, destroy: () => undefined })
}));

import PropertiesListView from "@nucleum/features/collections/properties/PropertiesListView.svelte";
import { Resource } from "@nucleum/datafn/resource.enum";

function renderList(onShowAll?: () => void) {
  return render(PropertiesListView, {
    props: {
      values: {},
      types: [
        {
          id: "collection:1",
          properties: [
            {
              id: "property:1",
              label: "Pinned",
              type: "text",
              isShowOnNodePage: true
            }
          ]
        }
      ] as never,
      resource: Resource.objective,
      context: "mainpanel",
      item: { id: "objective:1" } as never,
      onShowAll
    }
  });
}

afterEach(() => cleanup());

describe("See all in the pinned properties list", () => {
  it("shows when the host can open every property", () => {
    const view = renderList(vi.fn());
    expect(view.queryByText("See all")).not.toBeNull();
  });

  it("is left out when nothing would handle it", () => {
    const view = renderList();
    expect(view.queryByText("Properties")).not.toBeNull();
    expect(view.queryByText("See all")).toBeNull();
  });
});
