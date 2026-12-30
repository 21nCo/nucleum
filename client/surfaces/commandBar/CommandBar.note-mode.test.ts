import "./CmdResults.test.mocks";
import { stubCommandBarBrowser } from "./CommandBar.test.browser";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Action } from "@nucleum/client/config/action.enum";
import { ActionType } from "@nucleum/client/config/action.type";
import { Product } from "@nucleum/client/config/product.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import { AccessMode } from "@nucleum/datafn/resource.type";
import { saveQuickNote } from "@nucleum/features/memory/capture/capture-persistence";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { appEvents } from "@nucleum/shared-state/events/app-events.store";
import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";
import {
  confirmationNotification,
  toasts
} from "@nucleum/shared-state/notifications/notification.store";
import { AlertType } from "@nucleum/shared-state/notifications/notification.type";
import { searchResources } from "@nucleum/shared-state/resources/resource-search";
import { navigation } from "@nucleum/shell/navigation/navigation";
import modalEvent from "@nucleum/shell/overlays/modal.store";
import context from "@nucleum/client/runtime/context.store";
import { Embed } from "@nucleum/client/runtime/context.type";
import account from "@nucleum/client/runtime/account/account.store";
import { UserDataMode, UserSessionType } from "@nucleum/client/runtime/account/account.type";
import CommandBar from "./CommandBar.svelte";

vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({
    resolveAction: (action: string) => action === Action.NEW_COMMANDS
      ? { action, type: ActionType.SEARCH_CMD, label: "New" }
      : null,
    runAction: vi.fn()
  })
}));
vi.mock("@nucleum/features/memory/capture/capture-persistence", () => ({
  saveQuickNote: vi.fn()
}));

vi.mock("@nucleum/shared-state/resources/action-renderer", async () => {
  const { default: CommandBar } = await import("./CommandBar.svelte");
  const renderAction = (
    anchor: Parameters<typeof CommandBar>[0],
    props: { params?: { scope?: "all" | "search"; command?: string; commandType?: ActionType } }
  ) => CommandBar(anchor, {
    get scope() {
      return props.params?.scope;
    },
    get command() {
      return props.params?.command;
    },
    get commandType() {
      return props.params?.commandType;
    }
  });
  return { requireActionRenderer: () => renderAction };
});

const save = vi.mocked(saveQuickNote);
const noteId = "node:test-quick-note";

function mountBar(props: { scope?: "all" | "search" } = {}) {
  const bar = render(CommandBar, { props });
  const input = bar.getByTestId("command-bar-input") as HTMLInputElement;
  return {
    ...bar,
    input,
    type: (value: string) => fireEvent.input(input, { target: { value } }),
    press: (key: string) => fireEvent.keyDown(input, { key })
  };
}

describe("super bar quick notes", () => {
  beforeAll(stubCommandBarBrowser);

  afterEach(() => {
    appEvents.publish(GlobalEvent.USER_LOGIN);
    appStore.initializeProductInformation({ product: Product.NUCLEUM, env: "dev" });
    toasts.reset();
    save.mockReset();
    modalEvent.reset();
    context.update((current) => ({ ...current, embed: Embed.NONE }));
    vi.restoreAllMocks();
  });

  it("recognizes a leading backtick and preserves backticks inside the note", async () => {
    const bar = mountBar();
    await bar.type("Buy `milk`");
    expect(bar.queryByTestId("super-bar-mode-chip")).toBeNull();
    expect(bar.input.value).toBe("Buy `milk`");

    await bar.type("` Buy `milk`");
    expect(bar.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");
    expect(bar.input.value).toBe("Buy `milk`");
    expect(bar.queryByTestId("super-bar-group-result")).toBeNull();
  });

  it("saves once while Enter repeats and opens the saved note only from the toast", async () => {
    const hide = vi.spyOn(modalEvent, "hide").mockImplementation(() => {});
    const open = vi.spyOn(navigation, "openResource").mockImplementation(() => {});
    let finishSave!: (id: Awaited<ReturnType<typeof saveQuickNote>>) => void;
    save.mockReturnValue(new Promise((resolve) => {
      finishSave = resolve;
    }));
    const bar = mountBar();
    const url = window.location.href;

    await bar.type("`Buy milk");
    await bar.press("Enter");
    await bar.press("Enter");
    expect(save).toHaveBeenCalledExactlyOnceWith("Buy milk");
    expect(hide).not.toHaveBeenCalled();
    finishSave(noteId);

    await vi.waitFor(() => expect(hide).toHaveBeenCalledExactlyOnceWith(Action.CMD));
    expect(window.location.href).toBe(url);
    expect(open).not.toHaveBeenCalled();
    const [toast] = get(toasts);
    expect(toast).toMatchObject({ type: AlertType.SUCCESS, actionText: "Open" });
    toast.callback?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(noteId, AccessMode.PAGE);
  });

  it("ignores blank Enter, leaves note mode on empty Backspace and cancels on Escape", async () => {
    const hide = vi.spyOn(modalEvent, "hide").mockImplementation(() => {});
    const bar = mountBar();
    await bar.type("`");
    await bar.press("Enter");
    expect(bar.getByTestId("super-bar-mode-chip")).toBeTruthy();
    await bar.press("Backspace");
    expect(bar.queryByTestId("super-bar-mode-chip")).toBeNull();
    expect(hide).not.toHaveBeenCalled();

    await bar.type("`Discard this");
    await bar.press("Escape");
    expect(hide).toHaveBeenCalledExactlyOnceWith(Action.CMD);
    expect(save).not.toHaveBeenCalled();
  });

  it("retains the entered text and shows an error after a failed write", async () => {
    const hide = vi.spyOn(modalEvent, "hide").mockImplementation(() => {});
    save.mockRejectedValueOnce(new Error("Test write failed"));
    const bar = mountBar();
    await bar.type("`Buy milk");
    await bar.press("Enter");

    await vi.waitFor(() => expect(get(toasts)).toEqual([
      expect.objectContaining({ type: AlertType.ERROR })
    ]));
    expect(bar.input.value).toBe("Buy milk");
    expect(bar.input.readOnly).toBe(false);
    expect(hide).not.toHaveBeenCalled();
  });

  it("keeps a pending draft through Escape so a failed write can be retried", async () => {
    const hide = vi.spyOn(modalEvent, "hide").mockImplementation(() => {});
    let rejectSave!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_, reject) => {
      rejectSave = reject;
    }));
    const bar = mountBar();
    await bar.type("`Buy milk");
    await bar.press("Enter");
    await bar.press("Escape");

    expect(hide).not.toHaveBeenCalled();
    expect(bar.input.value).toBe("Buy milk");
    expect(bar.input.readOnly).toBe(true);
    rejectSave(new Error("Test write failed"));
    await vi.waitFor(() => expect(bar.input.readOnly).toBe(false));

    save.mockResolvedValueOnce(noteId);
    await bar.press("Enter");
    await vi.waitFor(() => expect(hide).toHaveBeenCalledExactlyOnceWith(Action.CMD));
    expect(save.mock.calls).toEqual([["Buy milk"], ["Buy milk"]]);
  });

  it.each([
    { path: "Escape outside the input", dismiss: (backdrop: HTMLElement) => fireEvent.keyDown(backdrop, { key: "Escape" }) },
    { path: "a backdrop click", dismiss: (backdrop: HTMLElement) => fireEvent.click(backdrop) },
    { path: "the phone Close button", dismiss: () => fireEvent.click(screen.getByText("Close")) }
  ])("keeps a pending draft through $path, which closes the bar again after the failed write", async ({ dismiss }) => {
    context.update((current) => ({ ...current, embed: Embed.HANDSET }));
    let rejectSave!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_, reject) => {
      rejectSave = reject;
    }));
    const { default: ModalLayer } = await import("@nucleum/shell/overlays/ModalLayer.svelte");
    const { container } = render(ModalLayer);
    modalEvent.notify({ path: Action.CMD, isShow: true });
    const input = await screen.findByTestId<HTMLInputElement>("command-bar-input");
    const backdrop = container.querySelector<HTMLElement>("[data-blank-modal]")!;
    await fireEvent.input(input, { target: { value: "`Buy milk" } });
    await fireEvent.keyDown(input, { key: "Enter" });

    await dismiss(backdrop);
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: true });
    expect(input.value).toBe("Buy milk");
    rejectSave(new Error("Test write failed"));
    await vi.waitFor(() => expect(input.readOnly).toBe(false));
    expect(input.value).toBe("Buy milk");

    await dismiss(backdrop);
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: false });
  });

  async function reopenAsSearch() {
    const { default: ModalLayer } = await import("@nucleum/shell/overlays/ModalLayer.svelte");
    render(ModalLayer);
    modalEvent.notify({ path: Action.CMD, isShow: true });
    const input = await screen.findByTestId<HTMLInputElement>("command-bar-input");
    await fireEvent.input(input, { target: { value: "`Buy milk" } });
    return {
      input,
      search: async () => {
        modalEvent.notify({ path: Action.CMD, isShow: true, componentParams: { scope: "search" } });
        await tick();
        expect(screen.getByTestId("command-bar-input")).toBe(input);
      }
    };
  }

  async function replaceWithNewCommand(input: HTMLInputElement) {
    modalEvent.notify({
      path: Action.CMD,
      isShow: true,
      componentParams: { command: Action.NEW_COMMANDS, commandType: ActionType.SEARCH_CMD }
    });
    await vi.waitFor(() => expect(input.isConnected).toBe(false));
    const replacement = await screen.findByTestId<HTMLInputElement>("command-bar-input");
    expect(replacement).not.toBe(input);
    expect(replacement.value).toBe("");
    expect(screen.getByText("New")).toBeTruthy();
  }

  async function reopenDefaultBar() {
    modalEvent.notify({ path: Action.CMD, isShow: true });
    await tick();
    return screen.findByTestId<HTMLInputElement>("command-bar-input");
  }

  it("restores a failed note after a keyed command replacement and lets Enter retry it", async () => {
    let rejectSave!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_, reject) => {
      rejectSave = reject;
    }));
    const { input } = await reopenAsSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    await replaceWithNewCommand(input);

    rejectSave(new Error("Test write failed"));
    await vi.waitFor(() => expect(get(toasts)).toEqual([
      expect.objectContaining({ type: AlertType.ERROR })
    ]));
    const reopened = await reopenDefaultBar();
    expect(reopened.value).toBe("Buy milk");
    expect(reopened.readOnly).toBe(false);
    expect(screen.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");

    save.mockResolvedValueOnce(noteId);
    await fireEvent.keyDown(reopened, { key: "Enter" });
    await vi.waitFor(() => expect(reopened.isConnected).toBe(false));
    expect(save.mock.calls).toEqual([["Buy milk"], ["Buy milk"]]);
    const fresh = await reopenDefaultBar();
    expect(fresh.value).toBe("");
    expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull();
  });

  it.each([
    {
      way: "Backspace",
      leave: (input: HTMLInputElement) => fireEvent.keyDown(input, { key: "Backspace" })
    },
    {
      way: "Clear",
      leave: () => fireEvent.click(screen.getByText("New").parentElement!.querySelector("button")!)
    }
  ])("restores a kept note in a bar that left its opening command with $way", async ({ leave }) => {
    const { input } = await reopenAsSearch();
    await replaceWithNewCommand(input);
    const replacement = screen.getByTestId<HTMLInputElement>("command-bar-input");
    await leave(replacement);
    await tick();

    expect(screen.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");
    expect(replacement.value).toBe("Buy milk");
    save.mockResolvedValueOnce(noteId);
    await fireEvent.keyDown(replacement, { key: "Enter" });
    expect(save).toHaveBeenCalledExactlyOnceWith("Buy milk");
  });

  it("keeps the Backspace that leaves a command from also editing the kept note", async () => {
    const { input } = await reopenAsSearch();
    await replaceWithNewCommand(input);
    const replacement = screen.getByTestId<HTMLInputElement>("command-bar-input");

    expect(await fireEvent.keyDown(replacement, { key: "Backspace" })).toBe(false);
    expect(replacement.value).toBe("Buy milk");
  });

  it("keeps a held Backspace that left a command out of the kept note until a new press or another key", async () => {
    const { input } = await reopenAsSearch();
    const holdBackspaceOutOfCommand = async (bar: HTMLInputElement) => {
      await fireEvent.input(bar, { target: { value: "" } });
      await fireEvent.keyDown(bar, { key: "Backspace", repeat: true });
      expect(bar.value).toBe("Buy milk");
      expect(await fireEvent.keyDown(bar, { key: "Backspace", repeat: true })).toBe(false);
      expect(await fireEvent.keyDown(bar, { key: "Backspace", repeat: true })).toBe(false);
    };
    await replaceWithNewCommand(input);
    const first = screen.getByTestId<HTMLInputElement>("command-bar-input");
    await holdBackspaceOutOfCommand(first);
    expect(await fireEvent.keyDown(first, { key: "Backspace" })).toBe(true);
    expect(await fireEvent.keyDown(first, { key: "Backspace", repeat: true })).toBe(true);

    await replaceWithNewCommand(await reopenDefaultBar());
    const second = screen.getByTestId<HTMLInputElement>("command-bar-input");
    await holdBackspaceOutOfCommand(second);
    await fireEvent.keyDown(second, { key: "a" });
    expect(await fireEvent.keyDown(second, { key: "Backspace", repeat: true })).toBe(true);
  });

  it("does not bring back a blank note", async () => {
    const { input } = await reopenAsSearch();
    await fireEvent.input(input, { target: { value: "  " } });
    await replaceWithNewCommand(input);
    const reopened = await reopenDefaultBar();
    expect(reopened.value).toBe("");
    expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull();

    await fireEvent.input(reopened, { target: { value: "`Feed cat" } });
    expect(reopened.value).toBe("Feed cat");
  });

  it("closes a bar with a blank note when a saved note opens", async () => {
    vi.spyOn(navigation, "openResource").mockImplementation(() => {});
    save.mockResolvedValueOnce(noteId);
    const { input } = await reopenAsSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(get(toasts)).toHaveLength(1));
    const fresh = await reopenDefaultBar();
    await fireEvent.input(fresh, { target: { value: "`" } });
    expect(screen.getByTestId("super-bar-mode-chip")).toBeTruthy();

    get(toasts)[0].callback?.();
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: false });
  });

  it("discards a restored draft when the Note bar is dismissed", async () => {
    const { input } = await reopenAsSearch();
    await replaceWithNewCommand(input);
    const reopened = await reopenDefaultBar();
    expect(reopened.value).toBe("Buy milk");

    modalEvent.hide(Action.CMD);
    await vi.waitFor(() => expect(reopened.isConnected).toBe(false));
    const fresh = await reopenDefaultBar();
    expect(fresh.value).toBe("");
    expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull();
  });

  it("clears a displaced draft when the account changes, even if the original account returns", async () => {
    const previousAccount = account.get();
    const originalAccount = {
      userId: "test-user-a",
      dataMode: UserDataMode.CLOUD,
      sessionType: UserSessionType.RETURNING
    };
    account.set(originalAccount);
    let rejectSave!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_, reject) => {
      rejectSave = reject;
    }));
    try {
      const { input } = await reopenAsSearch();
      await fireEvent.keyDown(input, { key: "Enter" });
      await replaceWithNewCommand(input);
      modalEvent.hide(Action.CMD);
      await vi.waitFor(() => expect(screen.queryByTestId("command-bar-input")).toBeNull());

      account.set({ ...originalAccount, userId: "test-user-b" });
      account.set(originalAccount);
      rejectSave(new Error("Test write failed"));
      const reopened = await reopenDefaultBar();
      expect(reopened.value).toBe("");
      expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull();
      expect(get(toasts)).toHaveLength(0);
    } finally {
      account.set(previousAccount);
    }
  });

  it.each([
    { from: "Search", typed: "Buy milk", isCommand: false },
    { from: "the commands list", typed: "> new", isCommand: false },
    { from: "a command", typed: "Buy milk", isCommand: true }
  ])("the bar starts empty after an account change", async ({ from, typed, isCommand }) => {
    const previousAccount = account.get();
    const originalAccount = {
      userId: "test-user-a",
      dataMode: UserDataMode.CLOUD,
      sessionType: UserSessionType.RETURNING
    };
    account.set(originalAccount);
    vi.mocked(searchResources).mockResolvedValue([{
      id: "node:test-result",
      resource: Resource.node,
      record: { id: "node:test-result", resource: Resource.node, label: "Buy milk result" },
      relevance: 1,
      score: 1
    }]);
    try {
      const { input: opened, search } = await reopenAsSearch();
      if (from === "Search") await search();
      else await fireEvent.keyDown(opened, { key: "Escape" });
      if (isCommand) {
        modalEvent.notify({
          path: Action.CMD,
          isShow: true,
          componentParams: { command: Action.NEW_COMMANDS, commandType: ActionType.SEARCH_CMD }
        });
        await screen.findByText("New");
      }
      const input = from === "the commands list"
        ? await reopenDefaultBar()
        : screen.getByTestId<HTMLInputElement>("command-bar-input");
      if (from !== "Search") await fireEvent.input(input, { target: { value: typed } });
      if (from === "Search") await screen.findByTestId("super-bar-result");
      const text = input.value;
      expect(text).not.toBe("");

      account.set({ ...originalAccount });
      await tick();
      expect(input.value).toBe(text);

      account.set({ ...originalAccount, userId: "test-user-b" });
      await tick();
      await vi.waitFor(() => expect(screen.getAllByTestId("command-bar-input")).toHaveLength(1));
      expect(screen.getByTestId<HTMLInputElement>("command-bar-input").value).toBe("");
      expect(screen.queryByTestId("super-bar-result")).toBeNull();
      expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull();
      expect(screen.queryByText("New")).toBeNull();
      expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: true });
      expect(get(modalEvent).componentParams).toBeUndefined();
    } finally {
      account.set(previousAccount);
      vi.mocked(searchResources).mockResolvedValue([]);
    }
  });

  it("the bar starts empty after an account change while the page is rebuilt", async () => {
    const previousAccount = account.get();
    const originalAccount = {
      userId: "test-user-a",
      dataMode: UserDataMode.CLOUD,
      sessionType: UserSessionType.RETURNING
    };
    account.set(originalAccount);
    try {
      const { input } = await reopenAsSearch();
      await replaceWithNewCommand(input);
      cleanup();
      account.set({ ...originalAccount, userId: "test-user-b" });

      const { default: ModalLayer } = await import("@nucleum/shell/overlays/ModalLayer.svelte");
      render(ModalLayer);
      const rebuilt = await screen.findByTestId<HTMLInputElement>("command-bar-input");
      await tick();
      expect(rebuilt.value).toBe("");
      expect(screen.queryByText("New")).toBeNull();
    } finally {
      account.set(previousAccount);
    }
  });

  it("announces Note mode and its Enter action through a live status", async () => {
    const bar = mountBar();
    const status = bar.getByRole("status");
    expect(status.textContent).toBe("");

    await bar.type("`");
    expect(status.textContent).toBe("Note mode. Press Enter to save.");
    await bar.press("Backspace");
    expect(status.textContent).toBe("");
  });

  it("lets Escape cancel IME composition without dismissing the note draft", async () => {
    const { input } = await reopenAsSearch();
    await fireEvent.compositionStart(input);
    await fireEvent.keyDown(input, { key: "Escape", isComposing: true });

    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: true });
    expect(input.value).toBe("Buy milk");
    await fireEvent.compositionEnd(input);
    await fireEvent.keyDown(input, { key: "Escape" });
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: false });
  });

  it("lets Escape dismiss a confirmation in front of a pending note", async () => {
    let rejectSave!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_, reject) => {
      rejectSave = reject;
    }));
    const { input } = await reopenAsSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    confirmationNotification.notify({
      title: "Test confirmation",
      message: "Confirm test action"
    });
    try {
      const confirmation = await screen.findByText("Confirm test action");
      await fireEvent.keyDown(confirmation, { key: "Escape" });
      await vi.waitFor(() => expect(screen.queryByText("Confirm test action")).toBeNull());
      expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: true });
      expect(input.readOnly).toBe(true);
    } finally {
      confirmationNotification.set(undefined);
      rejectSave(new Error("Test write failed"));
    }
    await vi.waitFor(() => expect(input.readOnly).toBe(false));
    expect(input.value).toBe("Buy milk");
  });

  it("leaves Escape in the note input to a confirmation in front of the bar", async () => {
    const { input } = await reopenAsSearch();
    confirmationNotification.notify({
      title: "Test confirmation",
      message: "Confirm test action"
    });
    try {
      await screen.findByText("Confirm test action");
      await fireEvent.keyDown(input, { key: "Escape" });
      await vi.waitFor(() => expect(screen.queryByText("Confirm test action")).toBeNull());
      expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: true });
      expect(input.value).toBe("Buy milk");
    } finally {
      confirmationNotification.set(undefined);
    }
    await fireEvent.keyDown(input, { key: "Escape" });
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: false });
  });

  it("leaves note mode when Search reopens the same bar, so Enter saves nothing", async () => {
    const { input, search } = await reopenAsSearch();
    expect(screen.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");
    await search();

    expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull();
    expect(input.value).toBe("Buy milk");
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    { outcome: "saved", text: "" },
    { outcome: "failed", text: "Buy milk" }
  ])("switches to Search once a pending note has $outcome", async ({ outcome, text }) => {
    let settle!: () => void;
    save.mockReturnValueOnce(new Promise((resolve, reject) => {
      settle = () => outcome === "saved" ? resolve(noteId) : reject(new Error("Test write failed"));
    }));
    const { input, search } = await reopenAsSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    await search();
    expect(input.value).toBe("Buy milk");
    settle();

    await vi.waitFor(() => expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull());
    expect(input.value).toBe(text);
    expect(input.readOnly).toBe(false);
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: true });
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("restores a failed draft for retry when Search returns to the same full bar", async () => {
    let rejectSave!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_, reject) => {
      rejectSave = reject;
    }));
    const { input, search } = await reopenAsSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    await search();
    rejectSave(new Error("Test write failed"));

    await vi.waitFor(() => expect(screen.queryByTestId("super-bar-mode-chip")).toBeNull());
    expect(input.value).toBe("Buy milk");
    await fireEvent.input(input, { target: { value: "Different search" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    expect(save).toHaveBeenCalledTimes(1);

    expect(await reopenDefaultBar()).toBe(input);
    expect(screen.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");
    expect(input.value).toBe("Buy milk");
    save.mockResolvedValueOnce(noteId);
    await fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(get(toasts)).toEqual([
      expect.objectContaining({ type: AlertType.ERROR }),
      expect.objectContaining({ type: AlertType.SUCCESS })
    ]));
    expect(save.mock.calls).toEqual([["Buy milk"], ["Buy milk"]]);
  });

  it.each([
    { bar: "closes Search, which would cover the note", reopenedWith: undefined, isShow: false },
    { bar: "keeps a bar that holds a new draft", reopenedWith: "`Feed cat", isShow: true }
  ])("opens the note saved behind Search and $bar", async ({ reopenedWith, isShow }) => {
    const open = vi.spyOn(navigation, "openResource").mockImplementation(() => {});
    let finishSave!: (id: Awaited<ReturnType<typeof saveQuickNote>>) => void;
    save.mockReturnValueOnce(new Promise((resolve) => {
      finishSave = resolve;
    }));
    const { input, search } = await reopenAsSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    await search();
    finishSave(noteId);
    await vi.waitFor(() => expect(get(toasts)).toHaveLength(1));
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow: true });
    if (reopenedWith) {
      modalEvent.notify({ path: Action.CMD, isShow: true });
      await tick();
      await fireEvent.input(input, { target: { value: reopenedWith } });
    }

    get(toasts)[0].callback?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(noteId, AccessMode.PAGE);
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow });
    if (reopenedWith) expect(input.value).toBe("Feed cat");
  });

  it.each([
    { bar: "closes a newly opened bar in Search", scope: "search", typed: "", isShow: false },
    { bar: "closes a newly opened bar with a query", scope: "all", typed: "milk", isShow: false },
    { bar: "keeps a newly opened bar that holds a draft", scope: "all", typed: "`Feed cat", isShow: true },
    { bar: "needs no open bar", scope: undefined, typed: "", isShow: false }
  ])("opens a note saved by a bar that is gone and $bar", async ({ scope, typed, isShow }) => {
    const open = vi.spyOn(navigation, "openResource").mockImplementation(() => {});
    save.mockResolvedValueOnce(noteId);
    const { input } = await reopenAsSearch();
    await fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(screen.queryByTestId("command-bar-input")).toBeNull());
    expect(get(toasts)).toHaveLength(1);
    const [{ callback }] = get(toasts);
    if (scope) {
      modalEvent.notify({ path: Action.CMD, isShow: true, componentParams: { scope } });
      const fresh = await screen.findByTestId<HTMLInputElement>("command-bar-input");
      expect(fresh).not.toBe(input);
      await fireEvent.input(fresh, { target: { value: typed } });
    }
    const hide = vi.spyOn(modalEvent, "hide");

    callback?.();
    expect(open).toHaveBeenCalledExactlyOnceWith(noteId, AccessMode.PAGE);
    expect(get(modalEvent)).toMatchObject({ path: Action.CMD, isShow });
    expect(hide).toHaveBeenCalledTimes(scope && !isShow ? 1 : 0);
    if (isShow) expect(screen.getByTestId<HTMLInputElement>("command-bar-input").value).toBe("Feed cat");
  });

  it.each([
    { typed: "`Existing draft", clipboard: "Buy milk\r\nFeed cat" },
    { typed: "", clipboard: "`Buy milk\nFeed cat" }
  ])("uses the first line of a multiline note paste", async ({ typed, clipboard }) => {
    save.mockResolvedValueOnce(noteId);
    const bar = mountBar();
    await bar.type(typed);
    bar.input.select();

    await fireEvent.paste(bar.input, {
      clipboardData: { getData: () => clipboard }
    });
    expect(bar.input.value).toBe("Buy milk");
    expect(bar.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");
    await bar.press("Enter");
    expect(save).toHaveBeenCalledExactlyOnceWith("Buy milk");
  });

  it("leaves provisional backticks alone until the composition commits", async () => {
    const bar = mountBar();
    await fireEvent.compositionStart(bar.input);
    await bar.type("`");
    expect(bar.queryByTestId("super-bar-mode-chip")).toBeNull();
    expect(bar.input.value).toBe("`");
    await bar.type("\u00e0 la carte");
    await fireEvent.compositionEnd(bar.input);
    expect(bar.queryByTestId("super-bar-mode-chip")).toBeNull();
    expect(bar.input.value).toBe("\u00e0 la carte");

    await fireEvent.compositionStart(bar.input);
    await bar.type("`Buy milk");
    expect(bar.queryByTestId("super-bar-mode-chip")).toBeNull();
    await fireEvent.compositionEnd(bar.input);
    expect(bar.getByTestId("super-bar-mode-chip").textContent?.trim()).toBe("Note");
    expect(bar.input.value).toBe("Buy milk");
  });

  it.each([
    { product: Product.POINTRON, scope: "all" },
    { product: Product.NUCLEUM, scope: "search" }
  ] as const)("treats backticks as regular text in $product / $scope", async ({ product, scope }) => {
    appStore.initializeProductInformation({ product, env: "dev" });
    const bar = mountBar({ scope });
    await bar.type("`Buy milk");

    expect(bar.input.value).toBe("`Buy milk");
    expect(bar.queryByTestId("super-bar-mode-chip")).toBeNull();
    expect(bar.queryByText("for quick note")).toBeNull();
  });
});
