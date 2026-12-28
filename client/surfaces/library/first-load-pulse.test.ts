import { render } from "@testing-library/svelte";
import { describe, expect, it } from "vitest";
import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
import { Arrangement } from "@21n/ui/elements/direction.enum";
import LibraryLoadingPulse from "./LibraryLoadingPulse.svelte";

describe("first load feedback", () => {
  it.each([
    { arrangement: Arrangement.LIST },
    { arrangement: Arrangement.GRID },
    { arrangement: Arrangement.GRID, isConstrainedWidth: true }
  ])("reports Library as busy while its first records load: %o", (props) => {
    const { container } = render(LibraryLoadingPulse, props);
    expect(container.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
  });

  it.each([Arrangement.LIST, Arrangement.GRID])(
    "does not report busy for more rows at the end of a list: %s",
    (arrangement) => {
      const { container } = render(LibraryLoadingPulse, { arrangement, isTail: true });
      expect(container.querySelector("[aria-busy]")).toBeNull();
    }
  );

  it("reports the status view as busy only while it is loading", async () => {
    const view = render(EmptyStatusView, { isLoadingState: true });
    expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
    await view.rerender({ isLoadingState: false, mainText: "No tasks" });
    expect(view.container.querySelector("[aria-busy]")).toBeNull();
  });
});
