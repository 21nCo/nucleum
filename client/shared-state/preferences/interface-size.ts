/**
 * Interface size, stored as `accessibilitySizingFactor`: 0 is smallest, 1 the
 * default and 2 the largest, in half steps. Older saved values (0, 1, 2) keep
 * their sizes.
 */
export const INTERFACE_SIZE_MIN = 0;
export const INTERFACE_SIZE_MAX = 2;
export const INTERFACE_SIZE_STEP = 0.5;

/** Base text size in px at a regular view scale, for an interface size. */
export function resolveInterfaceBaseSize(factor: number) {
  const clamped = Math.min(
    INTERFACE_SIZE_MAX,
    Math.max(INTERFACE_SIZE_MIN, Number.isFinite(factor) ? factor : 1)
  );
  return 14 + clamped * 2;
}

/**
 * Root font size before the view scale is added: the base size, made smaller
 * on very small views as before. On the smallest views the default size drops
 * 3px and the smallest and largest 2px, as they always did, with the half
 * steps between them.
 */
export function resolveInterfaceRootSize(factor: number, viewScale: number) {
  const base = resolveInterfaceBaseSize(factor);
  if (viewScale > 0.55) return base;
  if (viewScale > 0.45) return base - 2;
  const steps = (base - resolveInterfaceBaseSize(1)) / 2;
  return base - 3 + Math.abs(steps);
}

/** Label for an interface size, such as "Default" or "Larger +1". */
export function resolveInterfaceSizeLabel(factor: number) {
  const steps = Math.round((resolveInterfaceBaseSize(factor) - 16) / 1);
  if (steps === 0) return "Default";
  return steps > 0 ? `Larger +${steps}` : `Smaller ${steps}`;
}
