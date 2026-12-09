import { render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BASE_CONTEXT_ZONE_PANE,
  contextZone
} from "@nucleum/shell/topNav/contextZone/context-zone";

const mocks = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { log: vi.fn(), error: mocks.error, warn: vi.fn() }
}));

import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
import { registerEditModeFinisher } from "@nucleum/shared-state/resources/edit-mode-finish";
import { syncSingleKeyShortcutsEnabled } from "@nucleum/shared-state/preferences/single-key-shortcuts";
import { configureShortcutHost } from "@nucleum/shared-state/shortcuts/shortcut-host";
import { configureCommandHost } from "@nucleum/shared-state/commands/command-host";
import { ModifierKey } from "@21n/ui/elements/keyboard/keyboard.type";
import { Action } from "@nucleum/client/config/action.enum";
import ContextActionKeys from "./ContextActionKeys.svelte";

async function settle() {
  for (let index = 0; index < 5; index++) await tick();
}

/** Presses Cmd+E on the window; returns whether the press was taken. */
async function pressEditShortcut(
  target: EventTarget = window,
  { repeat = false } = {}
) {
  const event = new KeyboardEvent("keydown", {
    key: "e",
    code: "KeyE",
    metaKey: true,
    repeat,
    bubbles: true,
    cancelable: true
  });
  target.dispatchEvent(event);
  await settle();
  return event.defaultPrevented;
}

function menu(items: { value: string; callback: () => Promise<void> }[]) {
  return () => [
    {
      group: "all",
      items: items.map((item) => ({ ...item, label: item.value }))
    }
  ];
}

describe("Cmd+E on an open resource", () => {
  let release: (() => void)[] = [];

  beforeEach(() => {
    mocks.error.mockClear();
    document.body.innerHTML = "";
    configureShortcutHost({
      defaults: {
        [Action.EDIT_MODE]: { key: "e", modifiers: [ModifierKey.META] }
      },
      configurableActions: () => []
    });
    configureCommandHost({
      resolveAction: (slug) => ({ slug }) as never,
      runAction: vi.fn(),
      runResourceAction: vi.fn()
    });
    release.push(contextZone.host());
    release.push(contextZone.registerPane(BASE_CONTEXT_ZONE_PANE));
    const keys = render(ContextActionKeys);
    release.push(() => keys.unmount());
  });

  afterEach(() => {
    release.reverse().forEach((unregister) => unregister());
    release = [];
    contextZone.releasePane(BASE_CONTEXT_ZONE_PANE.id);
    syncSingleKeyShortcutsEnabled(true);
  });

  /** Opens node:1 with an Edit item; returns the edits it records. */
  function openEditableNode() {
    const edits: string[] = [];
    release.push(
      contextActions.register(BASE_CONTEXT_ZONE_PANE, {
        id: "node:1",
        resource: "node",
        resolve: menu([
          { value: "edit", callback: async () => void edits.push("node:1") }
        ])
      })
    );
    contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);
    return edits;
  }

  it("toggles the resource's edit mode instead of the app's", async () => {
    const edits = openEditableNode();

    expect(await pressEditShortcut()).toBe(true);
    expect(edits).toEqual(["node:1"]);
  });

  it("works with single-key shortcuts off", async () => {
    syncSingleKeyShortcutsEnabled(false);
    const edits = openEditableNode();

    expect(await pressEditShortcut()).toBe(true);
    expect(edits).toEqual(["node:1"]);
  });

  it("closes edit mode from inside the editor after it saves", async () => {
    const steps: string[] = [];
    release.push(
      contextActions.register(BASE_CONTEXT_ZONE_PANE, {
        id: "node:1",
        resource: "node",
        resolve: menu([
          { value: "edit", callback: async () => void steps.push("toggle") }
        ])
      }),
      registerEditModeFinisher("node:1", async () => {
        steps.push("save");
        return true;
      })
    );
    contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);
    const editor = document.createElement("textarea");
    document.body.append(editor);
    editor.focus();

    expect(await pressEditShortcut(editor)).toBe(true);
    expect(steps).toEqual(["save", "toggle"]);
  });

  it("leaves edit mode alone when another pane takes the keys during the save", async () => {
    const split = { id: "split", layer: 0 };
    release.push(contextZone.registerPane(split));
    const edits = openEditableNode();
    release.push(
      registerEditModeFinisher("node:1", async () => {
        contextZone.activatePane(split.id);
        return true;
      })
    );

    expect(await pressEditShortcut()).toBe(true);
    expect(edits).toEqual([]);
  });

  it("leaves edit mode alone when a dialog opens during the save", async () => {
    const edits = openEditableNode();
    release.push(
      registerEditModeFinisher("node:1", async () => {
        document.body.innerHTML = "<dialog open></dialog>";
        return true;
      })
    );

    expect(await pressEditShortcut()).toBe(true);
    expect(edits).toEqual([]);
  });

  it("keeps edit mode open when the save fails", async () => {
    const edits: string[] = [];
    release.push(
      contextActions.register(BASE_CONTEXT_ZONE_PANE, {
        id: "node:1",
        resource: "node",
        resolve: menu([
          { value: "edit", callback: async () => void edits.push("node:1") }
        ])
      }),
      registerEditModeFinisher("node:1", async () => false)
    );
    contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);

    await pressEditShortcut();
    expect(edits).toEqual([]);
  });

  it("leaves the press to the app's edit mode when the resource has no Edit", async () => {
    const stars: string[] = [];
    release.push(
      contextActions.register(BASE_CONTEXT_ZONE_PANE, {
        id: "node:1",
        resource: "node",
        resolve: menu([
          { value: "star", callback: async () => void stars.push("node:1") }
        ])
      })
    );
    contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);

    expect(await pressEditShortcut()).toBe(false);
    expect(stars).toEqual([]);
  });

  it("leaves the press alone while a dialog is open", async () => {
    const edits = openEditableNode();
    document.body.innerHTML = "<dialog open></dialog>";

    expect(await pressEditShortcut()).toBe(false);
    expect(edits).toEqual([]);
  });

  it("takes a held key's repeats without toggling again", async () => {
    const edits = openEditableNode();

    expect(await pressEditShortcut()).toBe(true);
    expect(await pressEditShortcut(window, { repeat: true })).toBe(true);
    expect(edits).toEqual(["node:1"]);
  });

  it("keeps taking a held key's repeats after the resource is gone, until Cmd is released", async () => {
    const edits: string[] = [];
    const unregister = contextActions.register(BASE_CONTEXT_ZONE_PANE, {
      id: "node:1",
      resource: "node",
      resolve: menu([
        { value: "edit", callback: async () => void edits.push("node:1") }
      ])
    });
    contextZone.activatePane(BASE_CONTEXT_ZONE_PANE.id);

    expect(await pressEditShortcut()).toBe(true);
    unregister();
    expect(await pressEditShortcut(window, { repeat: true })).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta" }));
    expect(await pressEditShortcut(window, { repeat: true })).toBe(false);
    expect(edits).toEqual(["node:1"]);
  });

  it("leaves a held plain letter to the editor after Cmd+E", async () => {
    openEditableNode();
    const editor = document.createElement("textarea");
    document.body.append(editor);
    editor.focus();
    expect(await pressEditShortcut(editor)).toBe(true);
    const letter = new KeyboardEvent("keydown", {
      key: "e",
      code: "KeyE",
      repeat: true,
      bubbles: true,
      cancelable: true
    });
    editor.dispatchEvent(letter);
    expect(letter.defaultPrevented).toBe(false);
  });

  it("leaves the press to another command bound to the same keys first", async () => {
    configureShortcutHost({
      defaults: {
        [Action.CMD]: { key: "e", modifiers: [ModifierKey.META] },
        [Action.EDIT_MODE]: { key: "e", modifiers: [ModifierKey.META] }
      },
      configurableActions: () => []
    });
    const edits = openEditableNode();

    expect(await pressEditShortcut()).toBe(false);
    expect(edits).toEqual([]);
  });

  it("does not log or act on plain letters", async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "e", cancelable: true })
    );
    await settle();
    expect(mocks.error).not.toHaveBeenCalled();
  });
});
