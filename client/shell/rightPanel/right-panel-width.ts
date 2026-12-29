import { Size } from "@21n/ui/elements/size.enum";

/** Width classes of a right panel tool of the given size. */
export function resolveRightPanelWidthClass(size: Size | undefined) {
  if (size === Size.sm) return "min-w-96 w-96";
  if (size === Size.lg) return "min-w-[36rem] w-[36rem]";
  if (size === Size.xl) return "w-1/2";
  return "w-[32rem]";
}
