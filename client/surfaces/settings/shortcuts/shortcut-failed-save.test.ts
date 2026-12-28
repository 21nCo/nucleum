import { fireEvent, render, screen } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { beforeEach, expect, it, vi } from "vitest";
import type { IKeyboardShortcutsStore } from "@21n/ui/elements/keyboard/shortcut.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import { Embed, OperatingSystem } from "@nucleum/client/runtime/context.type";
import { configureShortcutHost } from "@nucleum/shared-state/shortcuts/shortcut-host";
import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
import ShortcutSettings from "./ShortcutSettings.svelte";

const { currentNamespace, merge, read, snapshots } = await vi.hoisted(
  async () => {
    const { writable } = await import("svelte/store");
    return {
      currentNamespace: vi.fn(),
      merge: vi.fn(),
      read: vi.fn(),
      snapshots: writable<IKeyboardShortcutsStore>({})
    };
  }
);

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    currentNamespace,
    kv: {
      get: read,
      signal: () => snapshots,
      merge,
      set: vi.fn().mockResolvedValue({ ok: true })
    }
  }
}));
vi.mock("@nucleum/client/runtime/context.store", () => ({
  default: writable({ os: OperatingSystem.MACOS, embed: Embed.NONE })
}));
vi.mock("@nucleum/shared-state/preferences/user-preferences.store", () => ({
  userPreferences: writable({ isSingleKeyShortcutsEnabled: true })
}));
vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({
    resolveAction: (action: string) => ({
      label: action === "search" ? "Search" : "Library"
    })
  })
}));

beforeEach(() => {
  currentNamespace.mockReset().mockReturnValue("test-account");
  merge.mockReset();
  read.mockReset();
  configureShortcutHost({
    defaults: { library: { key: "l" } },
    configurableActions: () => ["library"]
  });
});

function expectActiveShortcut(key: string, inactiveKey: string) {
  const resolve = (key: string) =>
    keyboardShortcuts.resolveShortcut(new KeyboardEvent("keydown", { key }))
      .shortcut;
  expect(resolve(key)?.action).toBe("library");
  expect(resolve(inactiveKey)).toBeUndefined();
}

function expectDisplayedShortcut(key: string) {
  const label = key.toUpperCase();
  expect(
    screen.getByRole("button", { name: `Record shortcut for Library, ${label}` })
  ).toBeTruthy();
  const field = screen.getByLabelText<HTMLInputElement>("Shortcut for Library");
  expect(field.value).toBe(label);
}

async function startRecording(previousKey: string) {
  await fireEvent.click(
    screen.getByRole("button", {
      name: `Record shortcut for Library, ${previousKey.toUpperCase()}`
    })
  );
  return screen.getByRole<HTMLInputElement>("textbox", {
    name: "Shortcut for Library"
  });
}

async function recordShortcut(previousKey: string) {
  const field = await startRecording(previousKey);
  await fireEvent.keyDown(field, { key: "k" });
  await fireEvent.keyDown(field, { key: "Enter" });
  expect(merge).toHaveBeenCalledExactlyOnceWith(Resource.keyboardShortcuts, {
    library: { key: "k", modifiers: [] }
  });
}

function deferWrite<T = { ok: boolean }>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((finish) => (resolve = finish));
  return { promise, resolve };
}

it.each([
  { outcome: "failure result", previousKey: "l" },
  { outcome: "rejection", previousKey: "j" }
])("restores the active and displayed binding after a $outcome", async ({
  outcome,
  previousKey
}) => {
  const error = new Error("test write failed");
  if (outcome === "rejection") merge.mockRejectedValueOnce(error);
  else merge.mockResolvedValueOnce({ ok: false, error });
  const overrides: IKeyboardShortcutsStore =
    previousKey === "l" ? {} : { library: { key: previousKey } };
  await keyboardShortcuts.loader(overrides);
  const settings = render(ShortcutSettings);

  await recordShortcut(previousKey);

  expect(
    await screen.findByText("Could not save the shortcut. Please try again.")
  ).toBeTruthy();
  expectDisplayedShortcut(previousKey);
  expectActiveShortcut(previousKey, "k");
  expect(keyboardShortcuts.get()).toEqual(overrides);

  settings.unmount();
  render(ShortcutSettings);
  expectDisplayedShortcut(previousKey);
  expectActiveShortcut(previousKey, "k");
});

it("activates and displays a successful save after reopening Settings", async () => {
  merge.mockResolvedValueOnce({ ok: true, key: Resource.keyboardShortcuts });
  read.mockResolvedValueOnce({ library: { key: "k", modifiers: [] } });
  await keyboardShortcuts.loader({});
  const settings = render(ShortcutSettings);

  await recordShortcut("l");

  expectDisplayedShortcut("k");
  expectActiveShortcut("k", "l");
  settings.unmount();
  render(ShortcutSettings);
  expectDisplayedShortcut("k");
  expectActiveShortcut("k", "l");
});

it("rolls back overlapping writes without restoring an earlier failed draft", async () => {
  const failure = { ok: false as const, error: new Error("test write failed") };
  const failWrites: (() => void)[] = [];
  merge.mockImplementation(
    () => new Promise((resolve) => failWrites.push(() => resolve(failure)))
  );
  await keyboardShortcuts.loader({});

  const firstSave = keyboardShortcuts.saveShortcut("library", { key: "j" });
  const secondSave = keyboardShortcuts.saveShortcut("library", { key: "k" });
  failWrites[0]();
  await firstSave;
  expectActiveShortcut("k", "j");

  failWrites[1]();
  await secondSave;
  expectActiveShortcut("l", "k");
});

it("updates the binding when Settings reopened before the save failed", async () => {
  const write = deferWrite();
  merge.mockReturnValueOnce(write.promise);
  await keyboardShortcuts.loader({});
  const settings = render(ShortcutSettings);

  await recordShortcut("l");
  settings.unmount();
  render(ShortcutSettings);
  expectDisplayedShortcut("k");
  expectActiveShortcut("k", "l");

  write.resolve({ ok: false });
  expect(
    await screen.findByRole("button", { name: "Record shortcut for Library, L" })
  ).toBeTruthy();
  expectDisplayedShortcut("l");
  expectActiveShortcut("l", "k");
});

it("keeps an unrelated saved binding while the KV merge signal is partial", async () => {
  const write = deferWrite();
  const refresh = deferWrite<IKeyboardShortcutsStore>();
  const library = { key: "j" };
  const search = { key: "k" };
  merge.mockReturnValueOnce(write.promise);
  read.mockReturnValueOnce(refresh.promise);
  configureShortcutHost({
    defaults: { library: { key: "l" }, search: { key: "s" } },
    configurableActions: () => ["library", "search"]
  });
  await keyboardShortcuts.loader({ library, search: { key: "h" } });
  render(ShortcutSettings);

  const saving = keyboardShortcuts.saveShortcut("search", search);
  snapshots.set({ search });
  write.resolve({ ok: true });
  await saving;

  expectDisplayedShortcut("j");
  expectActiveShortcut("j", "l");
  expect(
    screen.getByRole("button", { name: "Record shortcut for Search, K" })
  ).toBeTruthy();
  expect(keyboardShortcuts.resolveShortcutForAction("search")?.key).toBe("k");

  snapshots.set({ library: { key: "n" }, search });
  refresh.resolve({ library, search });
  await refresh.promise;
  await vi.waitFor(() => expectDisplayedShortcut("n"));
  expectActiveShortcut("n", "j");
});

it("keeps a pending binding through snapshots and rolls it back to the acknowledged write", async () => {
  const first = deferWrite();
  const second = deferWrite();
  merge.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await keyboardShortcuts.loader({});
  const firstSave = keyboardShortcuts.saveShortcut("library", { key: "j" });
  const secondSave = keyboardShortcuts.saveShortcut("library", { key: "k" });

  const search = { key: "s" };
  snapshots.set({ search });
  expectActiveShortcut("k", "j");
  expect(keyboardShortcuts.get().search).toEqual(search);

  const library = { key: "j" };
  snapshots.set({ library, search });
  first.resolve({ ok: true });
  await firstSave;
  expectActiveShortcut("k", "j");

  second.resolve({ ok: false });
  await secondSave;
  expectActiveShortcut("j", "k");
  read.mockResolvedValueOnce({ search });
  snapshots.set({ search });
  await vi.waitFor(() => expectActiveShortcut("l", "j"));
});

it("preserves the draft when the window loses focus", async () => {
  await keyboardShortcuts.loader({});
  render(ShortcutSettings);
  const field = await startRecording("l");
  await fireEvent.keyDown(field, { key: "k" });

  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  try {
    await fireEvent.focusOut(field, { relatedTarget: null });
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(field.value).toBe("K");
  } finally {
    hasFocus.mockRestore();
  }
});

it("shows a newer binding when DataFn skips the completed write's snapshot", async () => {
  merge.mockResolvedValueOnce({ ok: true });
  read.mockResolvedValueOnce({ library: { key: "j" } });
  await keyboardShortcuts.loader({});
  const settings = render(ShortcutSettings);

  await keyboardShortcuts.saveShortcut("library", { key: "j" });
  expectActiveShortcut("j", "l");
  snapshots.set({ library: { key: "k" } });
  expectActiveShortcut("k", "j");

  settings.unmount();
  render(ShortcutSettings);
  expectDisplayedShortcut("k");
});

it("preserves a newer snapshot and a pending write while a completed save is read back", async () => {
  const nextWrite = deferWrite();
  const reading = deferWrite<IKeyboardShortcutsStore>();
  merge
    .mockResolvedValueOnce({ ok: true })
    .mockReturnValueOnce(nextWrite.promise);
  read.mockReturnValueOnce(reading.promise);
  await keyboardShortcuts.loader({});
  const completed = keyboardShortcuts.saveShortcut("library", { key: "j" });
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());

  snapshots.set({ library: { key: "m" } });
  expectActiveShortcut("m", "j");
  const pending = keyboardShortcuts.saveShortcut("library", { key: "k" });
  reading.resolve({ library: { key: "j" } });
  await completed;
  expectActiveShortcut("k", "m");

  nextWrite.resolve({ ok: false });
  await pending;
  expectActiveShortcut("m", "j");
});

it("retires earlier drafts when a newer write succeeds without a snapshot", async () => {
  const first = deferWrite();
  const third = deferWrite();
  merge
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ ok: true })
    .mockReturnValueOnce(third.promise);
  read.mockResolvedValueOnce({ library: { key: "k" } });
  await keyboardShortcuts.loader({});
  render(ShortcutSettings);

  const firstSave = keyboardShortcuts.saveShortcut("library", { key: "j" });
  const secondSave = keyboardShortcuts.saveShortcut("library", { key: "k" });
  const thirdSave = keyboardShortcuts.saveShortcut("library", { key: "n" });
  await secondSave;
  expectActiveShortcut("n", "k");

  third.resolve({ ok: false });
  await thirdSave;
  await screen.findByRole("button", { name: "Record shortcut for Library, K" });
  expectDisplayedShortcut("k");
  expectActiveShortcut("k", "j");

  first.resolve({ ok: true });
  await firstSave;
  expectActiveShortcut("k", "j");
  expect(read).toHaveBeenCalledOnce();
});

it.each(["failed", "unconfirmed", "confirmed"] as const)(
  "uses an intervening snapshot until the write is confirmed by readback: %s",
  async (outcome) => {
    const write = deferWrite();
    const baseline = { library: { key: "j" } };
    const newBinding = { library: { key: "k" } };
    const snapshot = { library: { key: "m" } };
    merge.mockReturnValueOnce(write.promise);
    if (outcome === "failed") {
      read.mockRejectedValueOnce(new Error("test read failed"));
    } else {
      read.mockResolvedValueOnce(outcome === "confirmed" ? newBinding : baseline);
    }
    await keyboardShortcuts.loader(baseline);
    render(ShortcutSettings);

    const saving = keyboardShortcuts.modify(newBinding);
    snapshots.set(snapshot);
    expectActiveShortcut("k", "m");
    write.resolve({ ok: true });
    await saving;

    const key = outcome === "confirmed" ? "k" : "m";
    await screen.findByRole("button", {
      name: `Record shortcut for Library, ${key.toUpperCase()}`
    });
    expectDisplayedShortcut(key);
    expectActiveShortcut(key, outcome === "confirmed" ? "m" : "k");
  }
);

it.each([{ ok: true }, { ok: false }])(
  "ignores a pending write from the previous namespace when it settles with $ok",
  async (outcome) => {
    const previousWrite = deferWrite();
    const nextWrite = deferWrite();
    merge
      .mockReturnValueOnce(previousWrite.promise)
      .mockReturnValueOnce(nextWrite.promise);
    await keyboardShortcuts.loader({ library: { key: "j" } });
    const previousSave = keyboardShortcuts.saveShortcut("library", {
      key: "k"
    });
    expectActiveShortcut("k", "j");

    currentNamespace.mockReturnValue("test-guest");
    snapshots.set({ library: { key: "m" } });
    expectActiveShortcut("m", "k");

    const nextSave = keyboardShortcuts.saveShortcut("library", { key: "n" });
    previousWrite.resolve(outcome);
    await previousSave;
    expectActiveShortcut("n", "k");
    expect(read).not.toHaveBeenCalled();

    nextWrite.resolve({ ok: false });
    await nextSave;
    expectActiveShortcut("m", "n");
  }
);

it.each(["Clear", "Accept", "Reset to old value"])(
  "suppresses browser chords on %s while preserving native keys",
  async (name) => {
    await keyboardShortcuts.loader({});
    render(ShortcutSettings);
    const field = await startRecording("l");
    await fireEvent.keyDown(field, { key: "k" });
    const control = screen.getByRole("button", { name });
    const Tab = { key: "Tab" };
    const keys = [
      { key: "k", ctrlKey: true },
      { key: "k", metaKey: true },
      { key: "k", altKey: true }
    ];
    for (const key of keys) {
      expect(await fireEvent.keyDown(control, key)).toBe(false);
    }
    for (const key of [
      Tab,
      { ...Tab, shiftKey: true },
      { key: " " },
      { key: "Enter" }
    ]) {
      expect(await fireEvent.keyDown(control, key)).toBe(true);
    }
  }
);
