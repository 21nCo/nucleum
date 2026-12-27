import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Orientation } from "@21n/ui/elements/direction.enum";
import SwitchInput from "@21n/ui/elements/toggle/SwitchInput.svelte";

afterEach(cleanup);

describe("SwitchInput expanded", () => {
  it("keeps the input frame's button around the switch by default", () => {
    const { getByRole } = render(SwitchInput, {
      label: { label: "Example option" },
      isExpanded: true
    });
    const box = getByRole("checkbox", { name: "Example option" });
    expect(box.closest("button")).not.toBeNull();
  });

  it.each([Orientation.Horizontal, Orientation.Vertical])(
    "renders a standalone named switch outside any other control (%s)",
    async (orientation) => {
      const onChange = vi.fn();
      const { getByRole, getByText, container } = render(SwitchInput, {
        label: { label: "Example option", orientation },
        isExpanded: true,
        isStandalone: true,
        onChange
      });
      const box = getByRole("checkbox", {
        name: "Example option"
      }) as HTMLInputElement;

      expect(container.querySelector("button")).toBeNull();
      expect(getByText("Example option").closest("label")).toBeNull();
      expect(container.querySelectorAll("label")).toHaveLength(1);

      await fireEvent.click(box);
      expect(box.checked).toBe(true);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0][0].detail).toBe(true);
    }
  );
});
