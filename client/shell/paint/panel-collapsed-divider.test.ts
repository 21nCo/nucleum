import { fireEvent, render, screen } from "@testing-library/svelte";
import { createRawSnippet, tick } from "svelte";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@tests/fixtures/match-media";

vi.mock("@nucleum/shared-state/resources/action-renderer", () => ({
  requireActionRenderer: () => undefined
}));

import view from "@21n/ui/environment/view.store";
import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";
import Panel from "./Panel.svelte";

const right = createRawSnippet(() => ({
  render: () => `<p data-testid="content">Fake content</p>`
}));

/** Everything the panel draws before the content's own container. */
function drawnLeftOfContent(content: HTMLElement) {
  const container = content.parentElement!;
  const siblings = Array.from(container.parentElement!.children);
  return siblings.slice(0, siblings.indexOf(container));
}

function renderPanel(isProminentDivider: boolean) {
  const result = render(Panel, {
    props: { title: "Fake panel", right, isProminentDivider }
  });
  const left = () => drawnLeftOfContent(result.getByTestId("content"));
  return { ...result, left };
}

beforeAll(() => {
  Element.prototype.animate = vi.fn(() => ({
    cancel: () => undefined,
    finished: Promise.resolve()
  })) as never;
});

beforeEach(() => view.refresh(1440, 900));

describe("Panel divider", () => {
  it.each([
    { name: "plain", isProminentDivider: false, dividers: 1 },
    { name: "prominent", isProminentDivider: true, dividers: 3 }
  ])(
    "draws the $name divider only while the side panel is shown",
    async ({ isProminentDivider, dividers }) => {
      const { container, left } = renderPanel(isProminentDivider);
      expect(container.querySelector("[data-side-panel]")).toBeTruthy();
      expect(left()).toHaveLength(1 + dividers);

      window.dispatchEvent(new CustomEvent(GlobalEvent.COLLAPSE_PANEL));
      await tick();
      expect(container.querySelector("[data-side-panel]")).toBeNull();
      expect(left()).toHaveLength(0);

      window.dispatchEvent(new CustomEvent(GlobalEvent.EXPAND_PANEL));
      await tick();
      expect(left()).toHaveLength(1 + dividers);
    }
  );

  it("draws nothing left of the content after the collapse button", async () => {
    const { container, left } = renderPanel(false);
    const buttons = container.querySelectorAll("[data-side-panel] button");
    await fireEvent.click(buttons[buttons.length - 1]);
    expect(left()).toHaveLength(0);
  });
});

describe("Panel heading", () => {
  const info = { body: "Fake help text." };

  it("is plain text beside its help when it has no Back action", () => {
    render(Panel, { props: { title: "Fake panel", info } });

    expect(screen.getByText("Fake panel").closest("button")).toBeNull();
    expect(
      screen.getAllByRole("button").map((button) => button.ariaLabel)
    ).toEqual(["About Fake panel", "Collapse panel"]);
  });

  it("goes back from its own button and not from the help", async () => {
    const onBack = vi.fn();
    render(Panel, {
      props: { title: "Fake panel", info, isShowBackButton: true, onBack }
    });
    const back = screen.getByRole("button", { name: "Back from Fake panel" });
    const help = screen.getByRole("button", { name: "About Fake panel" });
    expect(back.contains(help)).toBe(false);

    await fireEvent.click(help);
    expect(onBack).not.toHaveBeenCalled();
    await fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });
});
