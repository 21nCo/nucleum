import "@tests/fixtures/match-media";
import { LinkType } from "@nucleum/datafn/link.type";
import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LinkTypeIndicator from "./LinkTypeIndicator.svelte";

beforeEach(() => {
  delete (window as unknown as Record<string, unknown>).ontouchstart;
});

afterEach(() => {
  vi.useRealTimers();
  document.querySelectorAll(".tooltip").forEach((tip) => tip.remove());
});

describe("LinkTypeIndicator", () => {
  it("reports a click on its button", async () => {
    const onclick = vi.fn();
    render(LinkTypeIndicator, { props: { linkType: LinkType.DIRECT, onclick } });
    await fireEvent.click(screen.getByRole("button"));
    expect(onclick).toHaveBeenCalledOnce();
  });

  it("is named after the current link type", async () => {
    const { rerender } = render(LinkTypeIndicator, {
      props: { linkType: LinkType.MENTION, direction: "incoming" }
    });
    expect(screen.getByRole("button", { name: "Incoming mention" })).toBeTruthy();
    await rerender({ linkType: LinkType.MENTION, direction: "outgoing" });
    expect(screen.getByRole("button", { name: "Outgoing mention" })).toBeTruthy();
  });

  it("names the current link type in its tooltip after the type changes", async () => {
    vi.useFakeTimers();
    const { rerender } = render(LinkTypeIndicator, {
      props: { linkType: LinkType.MENTION, direction: "incoming" }
    });
    const button = screen.getByRole("button");
    const readTooltip = async () => {
      await fireEvent.mouseEnter(button);
      await vi.advanceTimersByTimeAsync(1000);
      const text = document.querySelector(".tooltip")?.textContent?.trim();
      await fireEvent.mouseLeave(button);
      await vi.advanceTimersByTimeAsync(1000);
      return text;
    };

    expect(await readTooltip()).toBe("Incoming mention");
    await rerender({ linkType: LinkType.MENTION, direction: "outgoing" });
    expect(await readTooltip()).toBe("Outgoing mention");
  });
});
