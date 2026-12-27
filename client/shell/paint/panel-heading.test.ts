import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@tests/fixtures/match-media";

vi.mock("@nucleum/shared-state/resources/action-renderer", () => ({
  requireActionRenderer: () => undefined
}));

import view from "@21n/ui/environment/view.store";
import Panel from "./Panel.svelte";

const info = { body: "Fake help text." };

describe("Panel heading", () => {
  beforeAll(() => {
    Element.prototype.animate = vi.fn(() => ({
      cancel: () => undefined,
      finished: Promise.resolve()
    })) as never;
  });

  beforeEach(() => view.refresh(1440, 900));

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
