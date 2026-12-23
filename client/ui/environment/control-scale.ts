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

const sizeOrder = [Size.xs, Size.sm, Size.md, Size.lg] as const;

/** Steps `size` down by `step` sizes, not below `floor`; a size at or below `floor` stays as it is. */
export function stepDownSize(
  size: Size,
  step: number,
  floor: Size = Size.xs
): Size {
  const index = sizeOrder.indexOf(size as (typeof sizeOrder)[number]);
  const whole = Number.isFinite(step) ? Math.floor(step) : 0;
  if (index < 0 || whole <= 0) return size;
  const floorIndex = Math.max(
    0,
    sizeOrder.indexOf(floor as (typeof sizeOrder)[number])
  );
  if (index <= floorIndex) return size;
  return sizeOrder[Math.max(floorIndex, index - whole)];
}
