import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { finishEditMode } from "@nucleum/shared-state/resources/edit-mode-finish";
import type { IActiveCollectionStore } from "./collection.store";

const mocks = vi.hoisted(() => ({ toastError: vi.fn() }));

vi.mock("@21n/ui/actions/resize.action", () => ({
  resizeListener: () => ({ destroy: () => undefined })
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: mocks.toastError }
}));

import CollectionTitleBar from "./CollectionTitleBar.svelte";

let nextId = 0;

/** A collection store that, like the real one, applies a rename first and rolls it back when the save fails. */
function fakeCollection(label: string) {
  const id = `collection:title-draft-${++nextId}`;
  const state = writable({ id, label, isInEditMode: true } as Record<
    string,
    unknown
  >);
  const saves: { label: string; settle: (ok: boolean) => void }[] = [];
  const store = {
    ...state,
    id,
    get: () => get(state),
    modify: vi.fn((value: { label: string }) => {
      const previous = get(state);
      state.update((current) => ({ ...current, ...value }));
      return new Promise<void>((resolve, reject) => {
        saves.push({
          label: value.label,
          settle: (ok) => {
            if (ok) return resolve();
            state.set(previous);
            reject(new Error("offline"));
          }
        });
      });
    }),
    toggleEditMode: (value: boolean) =>
      state.update((current) => ({ ...current, isInEditMode: value }))
  };
  return {
    id,
    state,
    saves,
    store: store as unknown as IActiveCollectionStore
  };
}

function titleInput() {
  return document.querySelector<HTMLInputElement>(
    'input[placeholder="Collection title"]'
  )!;
}

async function type(value: string) {
  const input = titleInput();
  input.value = value;
  await fireEvent.input(input);
}

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  mocks.toastError.mockReset();
});

describe("collection body title in edit mode", () => {
  function renderTitleBar(collection: IActiveCollectionStore) {
    return render(CollectionTitleBar, {
      props: { collection, accessPoint: ResourceAccessPoint.MARKDOWN_EMBED }
    });
  }

  it("keeps the newer top-bar title when a body draft is still open", async () => {
    const { default: ContextZoneEditableTitle } = await import(
      "@nucleum/features/records/ContextZoneEditableTitle.svelte"
    );
    const { id, state, saves, store } = fakeCollection("Original");
    renderTitleBar(store);
    await waitFor(() => expect(titleInput()).toBeTruthy());
    await type("Older body draft");
    const { getByTestId } = render(ContextZoneEditableTitle, {
      props: { store, label: "Original", placeholder: "Title", inputLabel: "Title",
        renameLabel: "Rename", testId: "collection-test-title" }
    });
    const topBar = getByTestId("collection-test-title-input");
    await fireEvent.input(topBar, { target: { value: "New top-bar title" } });
    await fireEvent.keyDown(topBar, { key: "Enter" });
    await waitFor(() => expect(saves.map(({ label }) => label)).toEqual(["New top-bar title"]));
    saves[0].settle(true);
    await waitFor(() => expect(get(state).isInEditMode).toBe(false));
    await waitFor(() => expect(saves.map(({ label }) => label)).toEqual(["New top-bar title"]));
    expect(get(state).label).toBe("New top-bar title");
    await finishEditMode(id, () => store.toggleEditMode(false));
  });

  it("keeps text typed during a failed exit save and stays in edit mode", async () => {
    const { id, state, saves, store } = fakeCollection("Old title");
    renderTitleBar(store);
    await waitFor(() => expect(titleInput()).toBeTruthy());

    await type("New title");
    const finishing = finishEditMode(id, () => store.toggleEditMode(false));
    await waitFor(() => expect(saves).toHaveLength(1));
    await type("New title, more");
    saves[0].settle(false);
    await finishing;

    expect(get(state).isInEditMode).toBe(true);
    expect(get(state).label).toBe("Old title");
    await waitFor(() => expect(titleInput().value).toBe("New title, more"));
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      "Could not save the title"
    );
  });

  it("follows a title saved elsewhere once its own draft has saved", async () => {
    const { id, state, saves, store } = fakeCollection("Old title");
    renderTitleBar(store);
    await waitFor(() => expect(titleInput()).toBeTruthy());

    await type("Body title");
    const finishing = finishEditMode(id, () => undefined);
    await waitFor(() => expect(saves).toHaveLength(1));
    saves[0].settle(true);
    await finishing;
    state.update((current) => ({ ...current, label: "Top bar title" }));
    await waitFor(() => expect(titleInput().value).toBe("Top bar title"));
    await finishEditMode(id, () => store.toggleEditMode(false));

    expect(saves).toHaveLength(1);
    expect(get(state).label).toBe("Top bar title");
    expect(get(state).isInEditMode).toBe(false);
  });

  it("keeps an edited draft when the editor is removed and shown again", async () => {
    const { saves, store } = fakeCollection("Old title");
    const { unmount } = renderTitleBar(store);
    await waitFor(() => expect(titleInput()).toBeTruthy());

    await type("Renamed before removal");
    unmount();
    renderTitleBar(store);

    await waitFor(() =>
      expect(titleInput().value).toBe("Renamed before removal")
    );
    expect(saves).toHaveLength(0);
  });

  it("saves text typed during the exit save before leaving edit mode", async () => {
    const { id, state, saves, store } = fakeCollection("Old title");
    renderTitleBar(store);
    await waitFor(() => expect(titleInput()).toBeTruthy());

    await type("New title");
    const finishing = finishEditMode(id, () => store.toggleEditMode(false));
    await waitFor(() => expect(saves).toHaveLength(1));
    await type("New title, more");
    saves[0].settle(true);
    await waitFor(() => expect(saves).toHaveLength(2));
    saves[1].settle(true);
    await finishing;

    expect(saves.map((save) => save.label)).toEqual([
      "New title",
      "New title, more"
    ]);
    expect(get(state).isInEditMode).toBe(false);
    expect(get(state).label).toBe("New title, more");
  });
});
