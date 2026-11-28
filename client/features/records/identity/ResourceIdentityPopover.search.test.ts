import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

type Deferred = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const mocks = vi.hoisted(() => ({
  recent: [] as Deferred[],
  searches: [] as (Deferred & { search: string })[]
}));

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@nucleum/features/records/identity/identity-collections", () => ({
  queryAddableCollections: (_resource: string, search?: string) =>
    new Promise((resolve, reject) => {
      if (search) mocks.searches.push({ resolve, reject, search });
      else mocks.recent.push({ resolve, reject });
    })
}));

import ResourceIdentityPopover from "@nucleum/features/records/identity/ResourceIdentityPopover.svelte";
import { Resource } from "@nucleum/datafn/resource.enum";

const OLD = [{ id: "collection:old", label: "Old team" }];

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

async function openSearch(typed: string) {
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
    target: { value: typed }
  });
  await settle();
  return view;
}

afterEach(() => {
  cleanup();
  mocks.recent = [];
  mocks.searches = [];
});

describe("ResourceIdentityPopover collection search", () => {
  it("finds an older collection by name and offers Create only once the search has finished", async () => {
    const view = await openSearch("old team");
    mocks.recent.at(-1)!.resolve([]);
    await settle();
    expect(mocks.searches.at(-1)!.search).toBe("old team");
    expect(view.queryByTestId("resource-identity-create")).toBeNull();

    mocks.searches.at(-1)!.resolve(OLD);
    await settle();
    expect(view.getByTestId("resource-identity-choice").textContent).toContain(
      "Old team"
    );
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
  });

  it("keeps a search result when the recent list arrives after it", async () => {
    const view = await openSearch("Old team");
    mocks.searches.at(-1)!.resolve(OLD);
    await settle();
    mocks.recent.at(-1)!.resolve([]);
    await settle();
    expect(view.getByTestId("resource-identity-choice").textContent).toContain(
      "Old team"
    );
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
  });

  it("offers Retry, not Create, when the lookup fails", async () => {
    const view = await openSearch("Old team");
    mocks.recent.at(-1)!.resolve([]);
    mocks.searches.at(-1)!.reject(new Error("offline"));
    await settle();
    expect(view.getByTestId("resource-identity-search-failed")).toBeTruthy();
    expect(view.queryByTestId("resource-identity-create")).toBeNull();

    const before = mocks.searches.length;
    await fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await settle();
    expect(mocks.searches.length).toBe(before + 1);
    mocks.searches.at(-1)!.resolve([]);
    await settle();
    expect(view.queryByTestId("resource-identity-search-failed")).toBeNull();
    expect(view.getByTestId("resource-identity-create")).toBeTruthy();
  });
});
