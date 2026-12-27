import { cleanup, render, screen } from "@testing-library/svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import { AppStyle } from "@21n/theme/app-style";
import { elementAppearance } from "@21n/ui/environment/element-environment.store";
import { Size } from "@21n/ui/elements/size.enum";
import { ButtonStyle } from "./button.type";
import Button from "./Button.svelte";

const initialAppearance = get(elementAppearance);

function renderClasses(appStyle: AppStyle, props: Record<string, unknown>) {
  elementAppearance.set({ ...initialAppearance, appStyle });
  render(Button, { props: { ariaLabel: "Example", ...props } });
  return [...screen.getByRole("button", { name: "Example" }).classList];
}

const cornersAndSize = (classes: string[]) =>
  classes.filter((name) => /^(rounded|h|w)-/.test(name)).sort();

describe("Button shape", () => {
  afterEach(() => {
    cleanup();
    elementAppearance.set(initialAppearance);
  });

  it.each([
    [AppStyle.Boxed, false, "rounded-md"],
    [AppStyle.Semi, false, "rounded-md"],
    [AppStyle.Rounded, false, "rounded-full"],
    [AppStyle.Boxed, true, "rounded-full"],
    [AppStyle.Semi, true, "rounded-full"],
    [AppStyle.Rounded, true, "rounded-full"]
  ])("in the %s style with isRound %s has %s corners", (style, isRound, radius) => {
    const classes = renderClasses(style, { icon: "cross", isRound });
    expect(cornersAndSize(classes)).toEqual([radius]);
  });

  it("keeps square corners on an edge-to-edge cell", () => {
    const classes = renderClasses(AppStyle.Boxed, { icon: "cross", isBoxed: true });
    expect(classes.filter((name) => name.startsWith("rounded"))).toEqual([]);
  });

  it.each([
    [AppStyle.Boxed, ["h-6", "rounded-full", "w-6"]],
    [AppStyle.Semi, ["h-8", "rounded-md", "w-8"]],
    [AppStyle.Rounded, ["h-8", "rounded-full", "w-8"]]
  ])("sizes and shapes an inset button for the %s style", (style, expected) => {
    const classes = renderClasses(style, {
      icon: "cross",
      size: Size.xs,
      isSquare: true,
      isInset: true
    });
    expect(cornersAndSize(classes)).toEqual(expected);
  });

  it.each([
    [true, Size.xs, ["h-6", "px-1.5"]],
    [true, Size.sm, ["h-8", "px-2"]],
    [true, Size.md, ["h-10", "px-3"]],
    [true, Size.lg, ["h-10", "px-3"]],
    [false, Size.xs, []]
  ])("with fixed height %s and size %s uses the expected dimensions", (isFixedHeight, size, dimensions) => {
    const classes = renderClasses(AppStyle.Boxed, {
      label: "Example",
      style: ButtonStyle.PLAIN,
      isFixedHeight,
      size
    });
    expect(classes.filter((name) => /^(h|px)-/.test(name)).sort()).toEqual(dimensions);
  });
});
