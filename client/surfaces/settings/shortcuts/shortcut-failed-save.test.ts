import { fireEvent, render, screen } from "@testing-library/svelte";
import { writable } from "svelte/store";
import { beforeEach, expect, it, vi } from "vitest";
import type { IKeyboardShortcutsStore } from "@21n/ui/elements/keyboard/shortcut.type";
import { Resource } from "@nucleum/datafn/resource.enum";
import { Embed, OperatingSystem } from "@nucleum/client/runtime/context.type";
import { configureShortcutHost } from "@nucleum/shared-state/shortcuts/shortcut-host";
import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
import ShortcutSettings from "./ShortcutSettings.svelte";

const { merge } = vi.hoisted(() => ({ merge: vi.fn() }));

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    kv: {
      signal: () => ({ subscribe: writable({}).subscribe }),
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
    resolveAction: () => ({ label: "Library" })
  })
}));

beforeEach(() => {
  merge.mockReset();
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
  const field = screen.getByPlaceholderText<HTMLInputElement>("record shortcut");
  expect(field.value).toBe(label);
}

async function recordShortcut(previousKey: string) {
  await fireEvent.click(
    screen.getByRole("button", {
      name: `Record shortcut for Library, ${previousKey.toUpperCase()}`
    })
  );
  const field = screen.getByRole("textbox", { name: "Shortcut for Library" });
  await fireEvent.keyDown(field, { key: "k" });
  await fireEvent.keyDown(field, { key: "Enter" });
  expect(merge).toHaveBeenCalledExactlyOnceWith(Resource.keyboardShortcuts, {
    library: { key: "k", modifiers: [] }
  });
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
