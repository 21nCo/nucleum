import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@nucleum/shared-state/resources/edit-mode-finish", () => ({
  registerEditModeFinisher: () => () => undefined
}));

function createStore(isInEditMode: boolean) {
  const state = writable({ label: "Original", isInEditMode });
  return {
    subscribe: state.subscribe,
    id: "node:read-only",
    modify: vi.fn(async () => undefined),
    toggleEditMode: vi.fn((value: boolean) =>
      state.update((current) => ({ ...current, isInEditMode: value }))
    )
  };
}

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

function renderTitle(
  store: ReturnType<typeof createStore>,
  isReadOnly: boolean
) {
  return render(ContextZoneEditableTitle, {
    props: {
      store,
      label: "Original",
      placeholder: "Untitled",
      inputLabel: "Title",
      renameLabel: "Rename",
      testId: "title",
      isReadOnly
    }
  });
}

afterEach(() => cleanup());

describe("ContextZoneEditableTitle", () => {
  it("names its input for assistive technology", async () => {
    const view = renderTitle(createStore(true), false);
    await settle();
    expect(view.getByTestId("title-input").getAttribute("aria-label")).toBe(
      "Title"
    );
    expect(view.getByRole("textbox", { name: "Title" })).toBeTruthy();
  });

  it("shows a read-only title as text that cannot start a rename", async () => {
    const store = createStore(false);
    const view = renderTitle(store, true);
    await settle();
    const title = view.getByTestId("title");
    expect(title.tagName).toBe("SPAN");
    expect(title.textContent).toBe("Original");
    expect(view.queryByRole("button", { name: "Rename" })).toBeNull();
    title.click();
    await settle();
    expect(store.toggleEditMode).not.toHaveBeenCalled();
    expect(view.queryByTestId("title-input")).toBeNull();
  });

  it("keeps a read-only title as text while its store is in edit mode", async () => {
    const view = renderTitle(createStore(true), true);
    await settle();
    expect(view.queryByTestId("title-input")).toBeNull();
    expect(view.getByTestId("title").textContent).toBe("Original");
  });

  it("names its rename button with the title it shows", async () => {
    const view = renderTitle(createStore(false), false);
    await settle();
    expect(
      view.getByRole("button", { name: "Rename: Original" }).textContent
    ).toContain("Original");
  });
});
