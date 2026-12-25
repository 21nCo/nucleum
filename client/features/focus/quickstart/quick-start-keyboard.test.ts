import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QuickStartThumbnail from "./QuickStartThumbnail.svelte";
import { focusableElements } from "@21n/ui/actions/focus-trap.action";
import { setupFocusKeyboard } from "../../../../tests/utils/focus-keyboard";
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

const keys = ["{Enter}", " "];

let quickStart: ReturnType<typeof vi.spyOn>;
let finishSession: ReturnType<typeof vi.spyOn>;
let openResource: ReturnType<typeof vi.spyOn>;

const user = setupFocusKeyboard();

function renderRow(props: Record<string, unknown> = {}) {
  const { container } = render(QuickStartThumbnail, {
    props: { item, layout: Layout.LIST, ...props } as never
  });
  return container.querySelector("button") as HTMLButtonElement;
}

beforeEach(() => {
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
  currentFocusItem.set(undefined);
  activeSession.shallowReset();
  vi.restoreAllMocks();
});

describe("Quick Start list row", () => {
  it("is one tab stop", async () => {
    const row = renderRow();

    expect(focusableElements(document.body)).toEqual([row]);
    await user.tab();
    expect(document.activeElement).toBe(row);
  });

  it("has no second button around its content", () => {
    renderRow();

    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it.each(keys)("starts focus once with '%s'", async (key) => {
    renderRow();

    await user.tab();
    await user.keyboard(key);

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
    renderRow();
    await waitFor(() => expect(screen.getByText("Now")).toBeTruthy());

    await user.tab();
    await user.keyboard(key);

    expect(finishSession).toHaveBeenCalledExactlyOnceWith({ isClose: true });
    expect(quickStart).not.toHaveBeenCalled();
  });

  it.each(keys)(
    "ignores '%s' on every row while a finish is pending",
    async (key) => {
      const other = { ...item, id: "objective:fake_b", label: "Fake other" };
      let completeFinish = () => {};
      finishSession.mockReturnValue(
        new Promise<void>((resolve) => (completeFinish = resolve)) as never
      );
      currentFocusItem.set({ id: item.id, start: new Date() } as never);
      await activeSession.modify(
        { isQuickStartOn: true, isSessionRunning: true, start: new Date() },
        { isPersist: false }
      );
      renderRow();
      render(QuickStartThumbnail, {
        props: { item: other, layout: Layout.LIST } as never
      });

      await user.tab();
      await user.keyboard(key);
      await waitFor(() =>
        expect(screen.getByText("Finishing session...")).toBeTruthy()
      );
      await user.keyboard(key);
      await user.tab();
      await user.keyboard(key);

      expect(finishSession).toHaveBeenCalledOnce();
      expect(quickStart).not.toHaveBeenCalled();

      completeFinish();
      await waitFor(() =>
        expect(screen.queryByText("Finishing session...")).toBeNull()
      );
      await user.keyboard(key);

      expect(quickStart).toHaveBeenCalledExactlyOnceWith(other.id);
    }
  );

  it.each(keys)("ignores '%s' while a start is pending", async (key) => {
    let completeStart = () => {};
    quickStart.mockReturnValue(
      new Promise<void>((resolve) => (completeStart = resolve)) as never
    );
    renderRow();

    await user.tab();
    await user.keyboard(key);
    await user.keyboard(key);

    expect(quickStart).toHaveBeenCalledOnce();
    completeStart();
  });

  it.each(keys)("opens the item in edit mode with '%s'", async (key) => {
    renderRow({ isInEditMode: true });

    await user.tab();
    await user.keyboard(key);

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
