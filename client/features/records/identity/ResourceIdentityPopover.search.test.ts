import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

type Deferred = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const mocks = vi.hoisted(() => ({
  recent: [] as Deferred[],
  searches: [] as (Deferred & { search: string })[],
  names: [] as (Deferred & { name: string })[]
}));

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@nucleum/features/records/identity/identity-collections", () => ({
  CollectionNameUndecidedError: class extends Error {},
  queryAddableCollections: (
    _resource: string,
    options: { search?: string } = {}
  ) =>
    new Promise((resolve, reject) => {
      if (options.search)
        mocks.searches.push({ resolve, reject, search: options.search });
      else mocks.recent.push({ resolve, reject });
    }),
  queryCollectionsNamed: (_resource: string, name: string) =>
    new Promise((resolve, reject) => {
      mocks.names.push({ resolve, reject, name });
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
  mocks.names = [];
});

/** Answers the latest lookup: its exact-name and its containing queries. */
function answerSearch(named: unknown[], containing: unknown[] = named) {
  mocks.names.at(-1)!.resolve(named);
  mocks.searches.at(-1)!.resolve(containing);
}

describe("ResourceIdentityPopover collection search", () => {
  it("finds an older collection by name and offers Create only once the search has finished", async () => {
    const view = await openSearch("old team");
    mocks.recent.at(-1)!.resolve([]);
    await settle();
    expect(mocks.searches.at(-1)!.search).toBe("old team");
    expect(mocks.names.at(-1)!.name).toBe("old team");
    expect(view.queryByTestId("resource-identity-create")).toBeNull();

    answerSearch(OLD);
    await settle();
    expect(view.getByTestId("resource-identity-choice").textContent).toContain(
      "Old team"
    );
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
  });

  it("keeps a search result when the recent list arrives after it", async () => {
    const view = await openSearch("Old team");
    answerSearch(OLD);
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
    mocks.names.at(-1)!.reject(new Error("offline"));
    mocks.searches.at(-1)!.resolve([]);
    await settle();
    expect(view.getByTestId("resource-identity-search-failed")).toBeTruthy();
    expect(view.queryByTestId("resource-identity-create")).toBeNull();

    const before = mocks.searches.length;
    await fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await settle();
    expect(mocks.searches.length).toBe(before + 1);
    expect(document.activeElement).toBe(
      view.getByTestId("resource-identity-search")
    );
    answerSearch([]);
    await settle();
    expect(view.queryByTestId("resource-identity-search-failed")).toBeNull();
    expect(view.getByTestId("resource-identity-create")).toBeTruthy();
  });

  it("finds an exact name that wider matches would crowd out", async () => {
    const view = await openSearch("50%");
    mocks.recent.at(-1)!.resolve([]);
    const crowd = Array.from({ length: 200 }, (_, index) => ({
      id: `collection:${index}`,
      label: `50x ${index}`
    }));
    answerSearch([{ id: "collection:fifty", label: "50%" }], crowd);
    await settle();
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
    expect(
      view
        .getAllByTestId("resource-identity-choice")
        .some((row) => row.textContent?.includes("50%"))
    ).toBe(true);
  });

  it("waits for a repeated lookup instead of reusing an earlier answer", async () => {
    const view = await openSearch("Fresh");
    mocks.recent.at(-1)!.resolve([]);
    answerSearch([]);
    await settle();
    expect(view.getByTestId("resource-identity-create")).toBeTruthy();

    const field = view.getByTestId("resource-identity-search");
    await fireEvent.input(field, { target: { value: "" } });
    await settle();
    await fireEvent.input(field, { target: { value: "Fresh" } });
    await settle();
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
    mocks.names.at(-1)!.reject(new Error("offline"));
    mocks.searches.at(-1)!.resolve([]);
    await settle();
    expect(view.getByTestId("resource-identity-search-failed")).toBeTruthy();
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
  });

  it("names the highlighted collection for the search field and hands focus back on Escape", async () => {
    const view = await openSearch("Old");
    mocks.recent.at(-1)!.resolve([]);
    answerSearch(OLD);
    await settle();
    const field = view.getByRole("combobox", {
      name: "Find or create a collection"
    });
    const list = view.getByRole("listbox", { name: "Collections" });
    expect(field.getAttribute("aria-controls")).toBe(list.id);
    const active = field.getAttribute("aria-activedescendant")!;
    expect(document.getElementById(active)?.textContent).toContain("Old team");

    await fireEvent.keyDown(field, { key: "Escape" });
    await settle();
    expect(view.queryByTestId("resource-identity-search")).toBeNull();
    expect(document.activeElement).toBe(
      view.getByTestId("resource-identity-add")
    );
  });

  it("focuses the collection combobox outside any interactive trigger", async () => {
    const view = await openSearch("Old team");
    const field = view.getByRole("combobox", {
      name: "Find or create a collection"
    });
    expect(document.activeElement).toBe(field);
    expect(field.parentElement?.closest("button, [role='button']")).toBeNull();
    expect(field.getAttribute("aria-expanded")).toBe("true");
    expect(field.getAttribute("aria-autocomplete")).toBe("list");
  });

  it("puts the placeholder color token on the collection search input", async () => {
    const view = await openSearch("");
    const field = view.getByRole("combobox", {
      name: "Find or create a collection"
    });
    expect(field.classList.contains("placeholder:text-fgs3")).toBe(true);
  });

  it("offers no Create for a name too many collections contain, and asks for more of it", async () => {
    const { CollectionNameUndecidedError } = await import(
      "@nucleum/features/records/identity/identity-collections"
    );
    const view = await openSearch("a");
    mocks.recent.at(-1)!.resolve([]);
    mocks.names.at(-1)!.reject(new CollectionNameUndecidedError());
    mocks.searches.at(-1)!.resolve(OLD);
    await settle();
    expect(view.queryByTestId("resource-identity-create")).toBeNull();
    expect(view.getByTestId("resource-identity-name-undecided")).toBeTruthy();
    expect(view.getByTestId("resource-identity-choice").textContent).toContain(
      "Old team"
    );
  });

  it("moves through the choices with the arrow keys, starts over on typing and creates on Enter", async () => {
    const onLink = vi.fn(async () => undefined);
    const onCreateCollection = vi.fn(async () => ({ id: "collection:new" }));
    const view = await openSearch("Old");
    await view.rerender({ onLink, onCreateCollection });
    mocks.recent.at(-1)!.resolve([]);
    answerSearch(OLD);
    await settle();
    const field = view.getByTestId("resource-identity-search");
    const highlighted = () =>
      document.getElementById(field.getAttribute("aria-activedescendant")!)
        ?.dataset.testid;
    expect(highlighted()).toBe("resource-identity-choice");
    await fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(highlighted()).toBe("resource-identity-create");

    await fireEvent.input(field, { target: { value: "Old t" } });
    answerSearch(OLD);
    await settle();
    expect(highlighted()).toBe("resource-identity-choice");

    await fireEvent.keyDown(field, { key: "ArrowUp" });
    await fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(onCreateCollection).toHaveBeenCalledWith("Old t", Resource.node);
    expect(onLink).toHaveBeenCalledWith("collection:new");
    expect(document.activeElement).toBe(
      view.getByTestId("resource-identity-add")
    );
  });
});
