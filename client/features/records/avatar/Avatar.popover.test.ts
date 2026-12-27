import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AvatarPickerContext,
  AvatarType
} from "@21n/ui/elements/avatarPicker/avatar.type";

type PopoverParams = { componentProps: Record<string, any> };

const mocks = vi.hoisted(() => ({
  node: undefined as HTMLElement | undefined,
  params: undefined as PopoverParams | undefined
}));

vi.mock("@nucleum/features/records/avatar/AvatarPicker.svelte", () => ({
  default: () => {}
}));
vi.mock("@21n/ui/actions/popover.action", () => ({
  popover: (node: HTMLElement, params: PopoverParams) => {
    mocks.node = node;
    mocks.params = params;
    return {
      update: (next: PopoverParams) => {
        mocks.params = next;
      }
    };
  }
}));

import Avatar from "@nucleum/features/records/avatar/Avatar.svelte";

afterEach(cleanup);

describe("Avatar edit button", () => {
  it("anchors the picker and closes it after an avatar is chosen or removed", async () => {
    const onChange = vi.fn();
    const onHide = vi.fn();
    const view = render(Avatar, { props: { isInEditMode: true, onChange } });
    const button = view.getByRole("button", { name: "+" });
    expect(mocks.node).toBe(button);
    button.addEventListener("hide", onHide);

    mocks.params!.componentProps.avatarClickCallback({
      name: "example",
      code: "1f600"
    });
    expect(onChange.mock.lastCall![0].detail.type).toBe(AvatarType.EMOJI);
    expect(onHide).toHaveBeenCalledTimes(1);

    mocks.params!.componentProps.deleteCallback();
    expect(onChange.mock.lastCall![0].detail).toBeNull();
    expect(onHide).toHaveBeenCalledTimes(2);
  });

  it("passes a changed context on to the picker", async () => {
    const view = render(Avatar, { props: { isInEditMode: true } });
    await view.rerender({ context: AvatarPickerContext.RATING_AVATAR });
    await tick();
    expect(mocks.params!.componentProps.context).toBe(
      AvatarPickerContext.RATING_AVATAR
    );
  });
});
