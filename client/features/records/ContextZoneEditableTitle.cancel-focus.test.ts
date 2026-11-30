import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";

vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});
vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@nucleum/shared-state/resources/edit-mode-finish", () => ({
  registerEditModeFinisher: () => () => undefined
}));

let storeCount = 0;

function createStore() {
  const state = writable({ label: "Original", isInEditMode: true });
  return {
    subscribe: state.subscribe,
    id: `node:cancel-${++storeCount}`,
    modify: vi.fn(async ({ label }: { label: string }) =>
      state.update((value) => ({ ...value, label }))
    ),
    toggleEditMode: (value: boolean) =>
      state.update((current) => ({ ...current, isInEditMode: value }))
  };
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
  for (let index = 0; index < 3; index++) await tick();
}

async function renderEditing() {
  const store = createStore();
  const outside = document.body.appendChild(document.createElement("button"));
  const view = render(ContextZoneEditableTitle, {
    props: {
      store,
      label: "Original",
      placeholder: "Untitled",
      inputLabel: "Title",
      renameLabel: "Rename",
      testId: "title"
    }
  });
  await settle();
  const input = view.getByTestId("title-input") as HTMLInputElement;
  input.focus();
  await fireEvent.input(input, { target: { value: "Changed" } });
  return { store, view, input, outside };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("ContextZoneEditableTitle Save and Cancel in the field", () => {
  it("keeps the draft unsaved when focus moves to Cancel, so Cancel discards it", async () => {
    const { store, view } = await renderEditing();
    const cancelButton = view.getByRole("button", { name: /cancel/i });
    cancelButton.focus();
    await settle();
    expect(store.modify).not.toHaveBeenCalled();

    await fireEvent.click(cancelButton);
    await settle();
    expect(store.modify).not.toHaveBeenCalled();
    expect(view.queryByTestId("title-input")).toBeNull();
  });

  it("saves the draft when focus leaves the field from Cancel", async () => {
    const { store, view, outside } = await renderEditing();
    view.getByRole("button", { name: /cancel/i }).focus();
    await settle();
    outside.focus();
    await settle();
    expect(store.modify).toHaveBeenCalledWith({ label: "Changed" });
  });
});
