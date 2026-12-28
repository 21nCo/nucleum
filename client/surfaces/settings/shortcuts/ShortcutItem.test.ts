import { fireEvent, render, screen } from "@testing-library/svelte";
import { expect, it, vi } from "vitest";
import { ModifierKey } from "@21n/ui/elements/keyboard/keyboard.type";
import ShortcutItem from "./ShortcutItem.svelte";

const saveShortcut = vi.hoisted(() => vi.fn());

vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({
    resolveAction: () => ({ label: "Library" })
  })
}));

vi.mock("@nucleum/shared-state/shortcuts/shortcuts.store", () => ({
  keyboardShortcuts: { saveShortcut }
}));

async function startRecording() {
  const onError = vi.fn();
  render(ShortcutItem, {
    action: "library",
    shortcut: { key: "l", modifiers: [] },
    onError
  });
  await fireEvent.click(
    screen.getByRole("button", { name: "Record shortcut for Library, L" })
  );
  const field = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Shortcut for Library"
  });
  expect(document.activeElement).toBe(field);
  return { field, onError };
}

it("keeps recording when Enter repeats after opening the recorder", async () => {
  saveShortcut.mockReset();
  const { field, onError } = await startRecording();

  await fireEvent.keyDown(field, { key: "Enter", repeat: true });

  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("");
  expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Reset to old value" })
  ).toBeTruthy();
  expect(onError).not.toHaveBeenCalled();
  expect(saveShortcut).not.toHaveBeenCalled();
});

it.each(["Clear", "Accept", "Reset to old value"])(
  "cancels recording from %s without closing Settings",
  async (control) => {
    saveShortcut.mockReset();
    const { field, onError } = await startRecording();
    await fireEvent.keyDown(field, { key: "k" });

    const button = screen.getByRole("button", { name: control });
    const onWindowKeydown = vi.fn();
    window.addEventListener("keydown", onWindowKeydown);
    try {
      button.focus();
      await fireEvent.keyDown(button, { key: "Escape" });
    } finally {
      window.removeEventListener("keydown", onWindowKeydown);
    }

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Record shortcut for Library, L" })
    );
    expect(field.value).toBe("L");
    expect(onWindowKeydown).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(saveShortcut).not.toHaveBeenCalled();
  }
);

it("saves the displayed modifiers after a modifier-only press", async () => {
  saveShortcut.mockReset().mockResolvedValue({ ok: true });
  const { field } = await startRecording();

  await fireEvent.keyDown(field, { key: "k", ctrlKey: true });
  await fireEvent.keyDown(field, {
    key: "Shift",
    ctrlKey: true,
    shiftKey: true
  });
  expect(field.value).toBe("Ctrl + K");
  await fireEvent.keyDown(field, { key: "Enter" });

  expect(saveShortcut).toHaveBeenCalledExactlyOnceWith("library", {
    key: "k",
    modifiers: [ModifierKey.CTRL]
  });
  expect(
    await screen.findByRole("button", {
      name: "Record shortcut for Library, Ctrl + K"
    })
  ).toBeTruthy();
});

it.each(["failed result", "rejection"])(
  "keeps the saved value on a %s",
  async (failure) => {
    saveShortcut.mockReset();
    if (failure === "failed result") {
      saveShortcut.mockResolvedValue({ ok: false });
    } else {
      saveShortcut.mockRejectedValue(new Error("test write failed"));
    }
    const { field, onError } = await startRecording();

    await fireEvent.keyDown(field, { key: "k" });
    await fireEvent.keyDown(field, { key: "Enter" });

    const trigger = await screen.findByRole("button", {
      name: "Record shortcut for Library, L"
    });
    expect(document.activeElement).toBe(trigger);
    expect(field.value).toBe("L");
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0].detail).toBe(
      "Could not save the shortcut. Please try again."
    );
  }
);
