import { fireEvent, render, within } from "@testing-library/svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import TopNavToasts from "./TopNavToasts.svelte";

describe("desktop toast actions", () => {
  beforeAll(() => {
    Element.prototype.animate = vi.fn(() => ({
      cancel: () => undefined,
      finished: Promise.resolve()
    })) as never;
  });

  afterEach(() => toasts.reset());

  it.each([false, true])("runs the visible action once in the raised host: %s", async (isRaised) => {
    const open = vi.fn();
    toasts.trigger({
      id: "test-note-toast",
      type: AlertType.SUCCESS,
      message: "Note saved",
      actionText: "Open",
      callback: open
    });
    const { getByRole } = render(TopNavToasts, { props: { isRaised } });

    await fireEvent.click(getByRole("button", { name: /^Open$/ }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("keeps actions available in the list and omits them for ordinary notifications", async () => {
    const reload = vi.fn();
    toasts.trigger({
      id: "test-app-update",
      type: AlertType.INFO,
      title: "App update available",
      actionText: "Reload",
      callback: reload
    });
    toasts.success("Link copied");
    const { getByTestId, getByRole, queryByRole } = render(TopNavToasts);

    expect(queryByRole("button", { name: /^Reload$/ })).toBeNull();
    expect(within(getByTestId("top-bar-toast-latest")).getAllByRole("button")).toHaveLength(2);
    await fireEvent.click(getByRole("button", { name: "2 notifications" }));
    await fireEvent.click(within(getByTestId("top-bar-toast-list")).getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("fills the action one shade above the bar and the list it sits on", async () => {
    toasts.trigger({
      id: "test-app-update",
      type: AlertType.INFO,
      title: "App update available",
      actionText: "Reload",
      callback: vi.fn()
    });
    toasts.trigger({
      id: "test-note-toast",
      type: AlertType.SUCCESS,
      message: "Note saved",
      actionText: "Open",
      callback: vi.fn()
    });
    const { getByTestId, getByRole } = render(TopNavToasts);
    await fireEvent.click(getByRole("button", { name: "2 notifications" }));

    const latest = within(getByTestId("top-bar-toast-latest")).getByRole("button", { name: /^Open$/ });
    const listed = within(getByTestId("top-bar-toast-list")).getByRole("button", { name: "Reload" });
    expect([...latest.classList]).toContain("bg-bgs3");
    expect([...listed.classList]).toEqual(expect.arrayContaining(["bg-bgs2", "group-hover/toast:bg-bgs3"]));
    expect([...listed.classList]).not.toContain("bg-bgs3");
  });
});
