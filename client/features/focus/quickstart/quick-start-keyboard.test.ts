import "fake-indexeddb/auto";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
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

const endSession = () =>
  activeSession.modify({ isSessionRunning: false }, { isPersist: false });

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

afterEach(async () => {
  currentFocusItem.set(undefined);
  await activeSession.modify(
    { isQuickStartOn: false, isSessionRunning: false },
    { isPersist: false }
  );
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
      finishSession.mockImplementation((async () => {
        await new Promise<void>((resolve) => (completeFinish = resolve));
        await endSession();
      }) as never);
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

  describe.each([Layout.LIST, Layout.GRID])(
    "while a start is still saving in the %s layout",
    (layout) => {
      const other = { ...item, id: "objective:fake_b", label: "Fake other" };

      beforeEach(async () => {
        quickStart.mockImplementation((async (id: string) => {
          currentFocusItem.set({ id, start: new Date() } as never);
          await activeSession.modify(
            { isQuickStartOn: true, isSessionRunning: true, start: new Date() },
            { isPersist: false }
          );
          await new Promise<void>(() => {});
        }) as never);
        finishSession.mockImplementation(endSession as never);
        renderRow({ layout });
        render(QuickStartThumbnail, {
          props: { item: other, layout } as never
        });
        await user.tab();
        await user.keyboard("{Enter}");
        await waitFor(() =>
          expect(screen.getAllByText("Not focused today")).toHaveLength(1)
        );
      });

      it("finishes at once with a second press", async () => {
        await user.keyboard("{Enter}");

        expect(finishSession).toHaveBeenCalledExactlyOnceWith({
          isClose: true
        });
        expect(quickStart).toHaveBeenCalledOnce();
      });

      it("switches at once to another row", async () => {
        await fireEvent.click(screen.getByText("Fake other"));

        await waitFor(() =>
          expect(quickStart).toHaveBeenLastCalledWith(other.id)
        );
        expect(finishSession).toHaveBeenCalledExactlyOnceWith({
          isQuickStartSwitch: true
        });
      });

      it("starts nothing when the finish inside a switch leaves the session running", async () => {
        finishSession.mockResolvedValueOnce(undefined as never);
        await fireEvent.click(screen.getByText("Fake other"));
        await tick();

        expect(finishSession).toHaveBeenCalledExactlyOnceWith({
          isQuickStartSwitch: true
        });
        expect(quickStart).toHaveBeenCalledOnce();

        await fireEvent.click(screen.getByText("Fake other"));

        await waitFor(() =>
          expect(quickStart).toHaveBeenLastCalledWith(other.id)
        );
        expect(finishSession).toHaveBeenCalledTimes(2);
      });

      it("ignores presses only until the finish inside a switch is done", async () => {
        let completeFinish = () => {};
        finishSession.mockImplementationOnce((async () => {
          await new Promise<void>((resolve) => (completeFinish = resolve));
          await endSession();
        }) as never);
        await fireEvent.click(screen.getByText("Fake other"));
        await fireEvent.click(screen.getByText("Fake other"));
        await fireEvent.click(screen.getByText("Fake objective"));
        expect(finishSession).toHaveBeenCalledOnce();
        expect(quickStart).toHaveBeenCalledOnce();

        completeFinish();
        await waitFor(() =>
          expect(quickStart).toHaveBeenLastCalledWith(other.id)
        );
        expect(quickStart).toHaveBeenCalledTimes(2);

        await tick();
        await fireEvent.click(screen.getByText("Fake other"));
        expect(finishSession).toHaveBeenLastCalledWith({ isClose: true });
      });
    }
  );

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
