import { getContext, hasContext, setContext } from "svelte";
import { Size } from "@21n/ui/elements/size.enum";

const controlScaleKey = Symbol("control-scale-step");

/**
 * Sets how many sizes switchers inside this component tree step down from
 * their default. A page whose top bar tab holds a switcher sets 1, so its own
 * switchers read below the top bar (docs/design/ui-hierarchy.md, rule 3).
 */
export function setControlScaleStep(step: number) {
  setContext(controlScaleKey, step);
}

/** The size step set by an enclosing page, or 0. */
export function getControlScaleStep(): number {
  return hasContext(controlScaleKey)
    ? (getContext<number>(controlScaleKey) ?? 0)
    : 0;
}

const sizeOrder: readonly Size[] = [
  Size.xxs,
  Size.xs,
  Size.sm,
  Size.md,
  Size.lg,
  Size.xl,
  Size.xxl
];

/**
 * Steps `size` down by `step` sizes, not below `floor`; a size at or below
 * `floor` stays as it is. `Size.full` is not on the scale, so as either
 * argument it leaves `size` as it is.
 */
export function stepDownSize(
  size: Size,
  step: number,
  floor: Size = Size.xs
): Size {
  const index = sizeOrder.indexOf(size);
  const floorIndex = sizeOrder.indexOf(floor);
  const whole = Number.isFinite(step) ? Math.floor(step) : 0;
  if (floorIndex < 0 || index <= floorIndex || whole <= 0) return size;
  return sizeOrder[Math.max(floorIndex, index - whole)];
}
