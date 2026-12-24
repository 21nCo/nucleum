import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QuickStartThumbnail from "./QuickStartThumbnail.svelte";
import {
  activeSession,
  currentFocusItem
} from "@nucleum/features/focus/session.store";
import { navigation } from "@nucleum/shell/navigation/navigation";
import { Layout } from "@nucleum/shell/layout-mode.type";
import { AccessMode } from "@nucleum/datafn/resource.type";

const mutate = vi.hoisted(() => vi.fn());

vi.mock("@nucleum/datafn/datafn.store", async (original) => {
  const actual =
    await original<typeof import("@nucleum/datafn/datafn.store")>();
  return {
    ...actual,
    datafn: new Proxy(actual.datafn, {
      get: (target, key) =>
        key === "objective" ? { mutate } : Reflect.get(target, key)
    })
  };
});

const item = { id: "objective:fake_a", label: "Fake objective", color: 2 };

const keys = ["Enter", " "];

/** Presses a key as a browser does: unless prevented, Enter and Space click the focused button. */
async function press(key: string) {
  const target = document.activeElement as HTMLElement;
  const isAllowed = await fireEvent.keyDown(target, { key });
  if (isAllowed) target.closest("button")?.click();
  await fireEvent.keyUp(target, { key });
}

/** Stands in for the app's global shortcut, which cancels a Space that reaches the window. */
function cancelSpace(event: KeyboardEvent) {
  if (event.key === " ") event.preventDefault();
}

/** The elements Tab visits, in order. */
function tabStops() {
  return Array.from(
    document.querySelectorAll<HTMLElement>("button, [tabindex]")
  ).filter((element) => element.tabIndex >= 0);
}

let quickStart: ReturnType<typeof vi.spyOn>;
let finishSession: ReturnType<typeof vi.spyOn>;
let openResource: ReturnType<typeof vi.spyOn>;

function renderRow(props: Record<string, unknown> = {}) {
  const { container } = render(QuickStartThumbnail, {
    props: { item, layout: Layout.LIST, ...props } as never
  });
  return container.querySelector("button") as HTMLButtonElement;
}

beforeEach(() => {
  window.addEventListener("keydown", cancelSpace);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  }));
  vi.spyOn(activeSession as any, "persist").mockResolvedValue(undefined);
  mutate.mockReset().mockResolvedValue(undefined);
  quickStart = vi
    .spyOn(activeSession, "quickStart")
    .mockResolvedValue(undefined as never);
  finishSession = vi
    .spyOn(activeSession, "finishSession")
    .mockResolvedValue(undefined as never);
  openResource = vi
    .spyOn(navigation, "openResource")
    .mockReturnValue(undefined as never);
});

afterEach(() => {
  window.removeEventListener("keydown", cancelSpace);
  currentFocusItem.set(undefined);
  activeSession.shallowReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Quick Start list row", () => {
  it("is one tab stop", async () => {
    const row = renderRow();

    expect(tabStops()).toEqual([row]);
  });

  it.each(keys)("starts focus once with '%s'", async (key) => {
    renderRow().focus();

    await press(key);

    expect(quickStart).toHaveBeenCalledExactlyOnceWith(item.id);
    expect(finishSession).not.toHaveBeenCalled();
  });

  it("starts focus once with a click on the row", async () => {
    renderRow();

    await fireEvent.click(screen.getByText("Fake objective"));

    expect(quickStart).toHaveBeenCalledExactlyOnceWith(item.id);
  });

  it.each(keys)("finishes the running session with '%s'", async (key) => {
    currentFocusItem.set({ id: item.id, start: new Date() } as never);
    await activeSession.modify(
      { isQuickStartOn: true, isSessionRunning: true, start: new Date() },
      { isPersist: false }
    );
    const row = renderRow();
    await waitFor(() => expect(screen.getByText("Now")).toBeTruthy());

    row.focus();
    await press(key);

    expect(finishSession).toHaveBeenCalledExactlyOnceWith({ isClose: true });
    expect(quickStart).not.toHaveBeenCalled();
  });

  it.each(keys)("opens the item in edit mode with '%s'", async (key) => {
    renderRow({ isInEditMode: true }).focus();

    await press(key);

    expect(openResource).toHaveBeenCalledExactlyOnceWith(
      item.id,
      AccessMode.PAGE
    );
    expect(quickStart).not.toHaveBeenCalled();
  });

  it("unpins without starting a session or opening the item", async () => {
    const onUnpin = vi.fn();
    renderRow({ isInEditMode: true, onUnpin });

    await fireEvent.click(screen.getByTestId("quick-focus-unpin-action"));

    await waitFor(() => expect(onUnpin).toHaveBeenCalledOnce());
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: item.id,
        record: { id: item.id, isPinnedForQuickFocus: false }
      })
    );
    expect(quickStart).not.toHaveBeenCalled();
    expect(finishSession).not.toHaveBeenCalled();
    expect(openResource).not.toHaveBeenCalled();
  });
});
