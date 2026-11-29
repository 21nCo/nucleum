import { render } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";
import { CaptureMethod } from "@nucleum/features/memory/capture/capture.type";
import TypeSelector from "@nucleum/features/memory/capture/TypeSelector.svelte";

const mocks = vi.hoisted(() => ({ offered: [] as string[] }));

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: { collection: { signal: () => undefined } }
}));
vi.mock("@datafn/svelte", async () => {
  const { readable } = await import("svelte/store");
  return {
    toSvelteStore: () => readable({ loading: false, data: [] })
  };
});
vi.mock("@nucleum/shared-state/preferences/ui-state/uiState.store", () => ({
  uiState: { getState: () => undefined, setState: () => undefined }
}));
vi.mock("@nucleum/shared-state/commands/command-host", () => ({
  requireCommandHost: () => ({ runAction: () => undefined })
}));
vi.mock(
  "@nucleum/features/memory/capture/typeSelector/TypeSelectorItem.svelte",
  () => ({
    default: (_anchor: Node, props: { item: { value: string } }) => {
      mocks.offered.push(props.item.value);
    }
  })
);

function offeredWith(props: { isPasteOffered?: boolean }) {
  mocks.offered = [];
  const view = render(TypeSelector, {
    props: {
      selected: CaptureMethod.MARKDOWN,
      isHideTypeShortcuts: true,
      ...props
    }
  });
  const offered = [...mocks.offered];
  view.unmount();
  return offered;
}

describe("Paste in Capture's type picker", () => {
  it("is offered by default", () => {
    expect(offeredWith({})).toContain(CaptureMethod.PASTE);
  });

  it("is left out of a Capture embedded in a page", () => {
    const offered = offeredWith({ isPasteOffered: false });
    expect(offered).toContain(CaptureMethod.MARKDOWN);
    expect(offered).not.toContain(CaptureMethod.PASTE);
  });
});
