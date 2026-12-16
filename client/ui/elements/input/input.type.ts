import type { Orientation, Placement } from "@21n/ui/elements/direction.enum";
import type { IPopoverOptions } from "@21n/ui/actions/popover.type";
import type { Size } from "@21n/ui/elements/size.enum";

export enum InputStyle {
  PLAIN = "plain",
  BORDERED = "bordered",
  FILLED = "filled"
}

export type InputLabel = {
  label: string;
  orientation?: Orientation;
  tooltip?: InputLabelInfoToolTip;
  isMarkRequired?: boolean;
  isShrink?: boolean;
  /** Wraps the label text while keeping a horizontal control on the same row. */
  isWrapText?: boolean;
  badge?: string;
};

export type InputLabelInfoToolTip = {
  body: string;
  action?: string;
  actionText?: string;
  size?: Size;
  isUseAbsolutePositioning?: boolean;
  placement?: Placement;
};

export type PopoverInputOptions = IPopoverOptions & {
  isPreventDefault?: boolean;
  isPreventDefaultStyling?: boolean;
};
