import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
  return { shown: [] as boolean[] };
});

vi.mock("@nucleum/client/runtime/logging/logger", () => ({
  logger: { error: vi.fn(), log: vi.fn(), info: vi.fn() }
}));
vi.mock("@nucleum/shared-state/resources/edit-mode-finish", () => ({
  registerEditModeFinisher: () => () => undefined
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@21n/ui/actions/popover.action", () => ({
  popover: (node: HTMLElement) => {
    const report = (open: boolean) => {
      mocks.shown.push(open);
      node.dispatchEvent(new CustomEvent("change", { detail: { open } }));
    };
    const show = () => report(true);
    const hide = () => report(false);
    node.addEventListener("show", show);
    node.addEventListener("hide", hide);
    return {
      update: () => undefined,
      destroy: () => {
        node.removeEventListener("show", show);
        node.removeEventListener("hide", hide);
      }
    };
  }
}));

import EditableTopBarTitle from "@nucleum/features/records/EditableTopBarTitle.svelte";

afterEach(() => {
  cleanup();
  mocks.shown = [];
});

function renderTitle() {
  return render(EditableTopBarTitle, {
    props: {
      id: "space:1",
      label: "Space",
      fallbackIcon: "space",
      placeholder: "Untitled space",
      inputLabel: "Space name",
      testId: "space-title",
      onRename: async () => undefined,
      onAvatarChange: () => undefined
    }
  });
}

describe("EditableTopBarTitle icon picker", () => {
  it("closes when its button is clicked again", async () => {
    const view = renderTitle();
    const button = view.getByTestId("space-title-avatar");
    await fireEvent.click(button);
    await tick();
    await fireEvent.click(button);
    await tick();
    expect(mocks.shown).toEqual([true, false]);
  });

  it("closes on Escape and returns focus to its button", async () => {
    const view = renderTitle();
    const button = view.getByTestId("space-title-avatar");
    await fireEvent.click(button);
    await tick();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
    );
    await tick();
    expect(mocks.shown).toEqual([true, false]);
    expect(document.activeElement).toBe(button);
  });
});
