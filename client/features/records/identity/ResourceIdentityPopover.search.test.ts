import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  finishSearch: (() => {}) as () => void,
  searches: [] as (string | undefined)[]
}));

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@nucleum/features/records/identity/identity-collections", () => ({
  queryAddableCollections: (_resource: string, search?: string) => {
    mocks.searches.push(search);
    if (!search) return Promise.resolve([]);
    return new Promise((resolve) => {
      mocks.finishSearch = () =>
        resolve([{ id: "collection:old", label: "Old team" }]);
    });
  }
}));

import ResourceIdentityPopover from "@nucleum/features/records/identity/ResourceIdentityPopover.svelte";
import { Resource } from "@nucleum/datafn/resource.enum";

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

afterEach(() => {
  cleanup();
  mocks.searches = [];
});

describe("ResourceIdentityPopover collection search", () => {
  it("finds an older collection by name and offers Create only once the search has finished", async () => {
    const view = render(ResourceIdentityPopover, {
      props: {
        getCollections: () => [],
        typeIcon: "book",
        typeLabel: "Markdown",
        collectionResource: Resource.node,
        onBrowseType: () => undefined,
        onOpenCollection: () => undefined,
        onLink: async () => undefined,
        onUnlink: async () => undefined,
        onCreateCollection: async () => ({ id: "collection:new" })
      }
    });
    await fireEvent.click(view.getByTestId("resource-identity-add"));
    await settle();
    await fireEvent.input(view.getByTestId("resource-identity-search"), {
      target: { value: "Old team" }
    });
    await settle();
    expect(mocks.searches).toContain("Old team");
    expect(view.queryByTestId("resource-identity-create")).toBeNull();

    mocks.finishSearch();
    await settle();
    expect(view.getByTestId("resource-identity-choice").textContent).toContain(
      "Old team"
    );
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
  });
});
