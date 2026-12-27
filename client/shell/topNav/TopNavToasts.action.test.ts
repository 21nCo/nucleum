import { fireEvent, render, within } from "@testing-library/svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { configureShortcutHost } from "@nucleum/shared-state/shortcuts/shortcut-host";
import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
import ShortcutRunner from "@nucleum/shell/shortcuts/ShortcutRunner.svelte";
import { KeyboardKey } from "@21n/ui/elements/keyboard/keyboard.type";
import TopNavToasts from "./TopNavToasts.svelte";

const runAction = vi.hoisted(() => vi.fn());
vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({
    resolveAction: (action: string) => ({ action }),
    runAction
  })
}));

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

  it("fills the action in the bar and gives the listed one a single hover treatment", async () => {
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
    expect([...listed.classList].filter((name) => /(^|:)bg-/.test(name) && !name.startsWith("[&"))).toEqual([
      "hover:bg-bgs3-striped"
    ]);
  });

  it.each([
    { name: "Space", key: " ", code: "Space" },
    { name: "Enter", key: "Enter", code: "Enter" }
  ])("leaves $name on an action to its button instead of an app shortcut", async ({ key, code }) => {
    runAction.mockClear();
    configureShortcutHost({
      defaults: {
        "test-search": { key: KeyboardKey.SPACE, code: KeyboardKey.SPACE },
        "test-enter": { key: KeyboardKey.ENTER }
      },
      configurableActions: () => []
    });
    keyboardShortcuts.loader({});
    render(ShortcutRunner);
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

    for (const action of [latest, listed]) {
      expect(await fireEvent.keyDown(action, { key, code })).toBe(true);
    }
    expect(runAction).not.toHaveBeenCalled();

    expect(await fireEvent.keyDown(document.body, { key, code })).toBe(false);
    expect(runAction).toHaveBeenCalledTimes(1);
  });
});
