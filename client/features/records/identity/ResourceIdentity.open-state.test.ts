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

vi.mock("@datafn/svelte", async () => {
  const { readable } = await import("svelte/store");
  return { toSvelteDataStore: () => readable({}) };
});
vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { recordsByIdsSignal: () => undefined }
}));
vi.mock("@nucleum/shared-state/notifications/notification.store", () => ({
  toasts: { error: vi.fn() }
}));
vi.mock("@nucleum/features/records/identity/ResourceIdentityPopover.svelte", () => ({
  default: () => {}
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

import ResourceIdentity from "@nucleum/features/records/identity/ResourceIdentity.svelte";
import { Resource } from "@nucleum/datafn/resource.enum";

afterEach(() => {
  cleanup();
  mocks.shown = [];
});

function renderIdentity() {
  return render(ResourceIdentity, {
    props: {
      collectionIds: [],
      typeIcon: "book",
      typeLabel: "Markdown",
      collectionResource: Resource.node,
      onBrowseType: () => undefined,
      onOpenCollection: () => undefined,
      onLink: async () => undefined,
      onUnlink: async () => undefined,
      onCreateCollection: async () => ({ id: "collection:1" })
    }
  });
}

describe("ResourceIdentity popover", () => {
  it("closes when its button is clicked again", async () => {
    const view = renderIdentity();
    const button = view.getByTestId("resource-identity");
    await fireEvent.click(button);
    await tick();
    await fireEvent.click(button);
    await tick();
    expect(mocks.shown).toEqual([true, false]);
  });

  it("closes on Escape and returns focus to its button", async () => {
    const view = renderIdentity();
    const button = view.getByTestId("resource-identity");
    await fireEvent.click(button);
    await tick();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
    );
    await tick();
    expect(mocks.shown).toEqual([true, false]);
    expect(document.activeElement).toBe(button);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
    );
    await tick();
    expect(mocks.shown).toEqual([true, false]);
  });

  it("leaves Escape to a modal opened over the page", async () => {
    const view = renderIdentity();
    await fireEvent.click(view.getByTestId("resource-identity"));
    await tick();
    const modal = document.body.appendChild(document.createElement("div"));
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
    );
    await tick();
    expect(mocks.shown).toEqual([true]);
    modal.remove();
  });
});
