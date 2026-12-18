import { render } from "@testing-library/svelte";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock
} from "vitest";
import {
  contextZone,
  ContextZoneLayer
} from "@nucleum/shell/topNav/contextZone/context-zone";

const TEST_ALT_ACTIONS: Partial<Record<string, string>> = {
  ArrowLeft: "previous-context-view",
  ArrowRight: "next-context-view"
};

/**
 * Test key map: Option+Left / Option+Right resolve to the context view
 * commands and V to Next view tab, as an existing saved mapping for
 * `CYCLE_CONTEXT_VIEW` would; any other key has no shortcut.
 */
function resolveTestShortcut(event: KeyboardEvent) {
  const action = event.altKey
    ? TEST_ALT_ACTIONS[event.key]
    : event.key === "v"
      ? "cycle-context-view"
      : undefined;
  return action ? { action } : undefined;
}

vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({
    runAction: vi.fn(),
    resolveAction: () => ({})
  })
}));
vi.mock("@nucleum/shared-state/shortcuts/shortcuts.store", () => ({
  keyboardShortcuts: {
    isChordPrefix: () => false,
    resolveShortcut: (event: KeyboardEvent) => ({
      shortcut: resolveTestShortcut(event),
      modifiers: []
    })
  }
}));
vi.mock("@nucleum/shell/navigation/top-layer", () => ({
  closeTopLayer: vi.fn()
}));

import ShortcutRunner from "./ShortcutRunner.svelte";

function press(
  key: string,
  init: KeyboardEventInit = {},
  target: Element = document.body
) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init
  });
  target.dispatchEvent(event);
  return event;
}

const BASE_LAYERS = [ContextZoneLayer.BASE, ContextZoneLayer.BESIDE_BASE];

describe("ShortcutRunner with a full-screen overlay over a page switcher", () => {
  let release: () => void;
  let select: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    render(ShortcutRunner);
    select = vi.fn();
    // A resource beside the base page registers its tabs as page views.
    release = contextZone.registerViews(
      { id: "beside-base", layer: ContextZoneLayer.BESIDE_BASE },
      { views: { values: ["view", "chat"], active: "view", select } }
    );
    // Full-screen overlay: only the overlay layer is visible and it mounts
    // no pane scope.
    contextZone.setVisibleLayers([ContextZoneLayer.OVERLAY]);
  });

  afterEach(() => {
    release();
    contextZone.setVisibleLayers(undefined);
  });

  it("leaves Option arrows and number keys alone", () => {
    const arrow = press("ArrowRight", { altKey: true });
    const digit = press("2");

    expect(select).not.toHaveBeenCalled();
    expect(arrow.defaultPrevented).toBe(false);
    expect(digit.defaultPrevented).toBe(false);
  });

  it("switches the page's views again once the overlay closes", () => {
    contextZone.setVisibleLayers(BASE_LAYERS);

    const arrow = press("ArrowRight", { altKey: true });
    expect(select).toHaveBeenLastCalledWith("chat");
    expect(arrow.defaultPrevented).toBe(true);

    const digit = press("2");
    expect(select).toHaveBeenCalledTimes(2);
    expect(digit.defaultPrevented).toBe(true);
  });
});

describe("ShortcutRunner view keys on a visible page switcher", () => {
  let release: () => void;
  let select: Mock<(value: string) => void>;

  beforeEach(() => {
    document.body.innerHTML = "";
    render(ShortcutRunner);
    select = vi.fn<(value: string) => void>();
    release = contextZone.registerViews(
      { id: "base", layer: ContextZoneLayer.BASE },
      { views: { values: ["view", "chat"], active: "view", select } }
    );
    contextZone.setVisibleLayers(BASE_LAYERS);
  });

  afterEach(() => {
    release();
    contextZone.setVisibleLayers(undefined);
    document.body.innerHTML = "";
  });

  it("steps the views with a key bound to Next view tab", () => {
    const key = press("v");
    expect(select).toHaveBeenLastCalledWith("chat");
    expect(key.defaultPrevented).toBe(true);
  });

  it("leaves the Next view tab key alone when another handler consumed it", () => {
    const consumer = document.createElement("div");
    consumer.addEventListener("keydown", (event) => event.preventDefault());
    document.body.append(consumer);

    press("v", {}, consumer);
    expect(select).not.toHaveBeenCalled();
  });

  it("leaves a digit typed into a native select to the select", () => {
    const field = document.createElement("select");
    document.body.append(field);

    const digit = press("2", {}, field);
    expect(select).not.toHaveBeenCalled();
    expect(digit.defaultPrevented).toBe(false);
  });
});
