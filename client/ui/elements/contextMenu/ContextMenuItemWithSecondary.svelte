<script lang="ts">
  import type { IContextMenuItem } from "@21n/ui/elements/contextMenu/context-menu.type";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import ContextMenuItemBase from "@21n/ui/elements/contextMenu/ContextMenuItemBase.svelte";
  import { popover } from "@21n/ui/actions/popover.action";
  import { PopoverTriggerMethod } from "@21n/ui/actions/popover.type";
  let {
    item,
    size = Size.md,
    isOptionGroupRow = false,
    parentBgIndex = 1,
    onAction = undefined,
    onSelect = undefined
  }: {
    item: IContextMenuItem;
    size?: Size.sm | Size.md | Size.lg;
    /**
     * Option-group submenu row: spans the menu width and opens its submenu
     * top-aligned beside it.
     */
    isOptionGroupRow?: boolean;
    /** Background index the menu was opened on; the menu surface is one above. */
    parentBgIndex?: number;
    onAction?: ((event: CustomEvent<unknown>) => void) | undefined;
    onSelect?: ((event: CustomEvent<unknown>) => void) | undefined;
  } = $props();
  let isPopoverVisible = $state(false);
  let rowRef = $state<HTMLButtonElement>();
  let isOpenedByKeyboard = false;
  let isFocusInSubmenu = false;
  /**
   * Whether the submenu shows, read from the popover's change event, which
   * does not bubble, so it is listened to on the row itself.
   */
  let isSubmenuShown = false;
  const isFocusedOnKeyboardOpen = $derived(
    !!item.secondStepComponent?.isFocusedOnKeyboardOpen
  );
  const keyboardOpenKeys = ["ArrowRight", "Enter", " "];

  /** A click without a pointer (Enter, Space) opens the submenu by keyboard. */
  function handleClickCapture(event: MouseEvent) {
    isOpenedByKeyboard = event.detail === 0;
  }

  /**
   * Keeps the rest of a Space press, its repeats and its release, from the
   * submenu item that now has focus and from the page's shortcuts. It ends on
   * the release, or on the next press when the release was never seen, and not
   * with the row, which can close while Space is still down.
   */
  function consumeHeldSpace() {
    const view = rowRef?.ownerDocument.defaultView;
    if (!view) return;
    const consume = (event: KeyboardEvent) => {
      if (event.key !== " ") return;
      const isRepeat = event.type === "keydown" && event.repeat;
      if (!isRepeat) {
        view.removeEventListener("keydown", consume, true);
        view.removeEventListener("keyup", consume, true);
      }
      if (event.type === "keydown" && !isRepeat) return;
      event.preventDefault();
      event.stopPropagation();
    };
    view.addEventListener("keydown", consume, true);
    view.addEventListener("keyup", consume, true);
  }

  /**
   * For a submenu that takes focus on a keyboard open: Space and Right arrow
   * open a closed submenu like Enter does, and Enter, Space or Right arrow on
   * a submenu already shown, such as by hover, move focus into it without
   * toggling it. Enter opens through the browser's own click; Space cannot,
   * because an app-wide key handler prevents that click, so the row keeps
   * Space from that handler and its shortcuts, also while it stays held.
   */
  function handleKeydown(event: KeyboardEvent) {
    if (!isFocusedOnKeyboardOpen || !keyboardOpenKeys.includes(event.key))
      return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key === " ") {
      event.stopPropagation();
      consumeHeldSpace();
    }
    if (isSubmenuShown) {
      event.preventDefault();
      focusSubmenu();
      return;
    }
    if (event.key === "Enter") return;
    event.preventDefault();
    rowRef?.click();
  }

  const submenuId = "contextMenuPopoverSecondaryScreen";

  /**
   * The shown submenu, found where the popover renders it: in the row's own
   * root (a shadow root, or its document), else in the row's document.
   */
  function findSubmenu(row: HTMLElement): HTMLElement | null {
    const root = row.getRootNode();
    const own =
      "getElementById" in root
        ? (root as Document | ShadowRoot).getElementById(submenuId)
        : null;
    return own ?? row.ownerDocument.getElementById(submenuId);
  }

  /** The focused element, followed down through open shadow roots. */
  function deepActiveElement(row: HTMLElement): Element | null {
    let active = row.ownerDocument.activeElement;
    while (active?.shadowRoot?.activeElement)
      active = active.shadowRoot.activeElement;
    return active;
  }

  /** Focuses the first enabled item of the shown submenu. */
  function focusSubmenu() {
    if (!rowRef) return;
    const first = findSubmenu(rowRef)?.querySelector<HTMLElement>(
      "button:not([disabled])"
    );
    first?.focus();
    isFocusInSubmenu = !!first && deepActiveElement(rowRef) === first;
  }

  /**
   * For a submenu that takes focus on a keyboard open: focus moves to its
   * first item, and when it closes with focus lost, back to this row.
   */
  function handoffFocus(isOpen: boolean) {
    isSubmenuShown = isOpen;
    if (!isFocusedOnKeyboardOpen || !rowRef) return;
    if (isOpen) {
      if (isOpenedByKeyboard) focusSubmenu();
      return;
    }
    const { body, documentElement } = rowRef.ownerDocument;
    const active = deepActiveElement(rowRef);
    const isFocusLost = !active || active === body || active === documentElement;
    if (isFocusInSubmenu && isFocusLost && rowRef.isConnected) rowRef.focus();
    isFocusInSubmenu = false;
    isOpenedByKeyboard = false;
  }

  $effect(() => {
    const row = rowRef;
    if (!row) return;
    const onChange = (event: Event) =>
      handoffFocus(
        (event as CustomEvent<{ open?: boolean }>).detail?.open ?? false
      );
    row.addEventListener("change", onChange);
    return () => row.removeEventListener("change", onChange);
  });

  function handleSelect(value: unknown) {
    onSelect?.(new CustomEvent<unknown>("select", { detail: value }));
  }

  function handleAction(value: unknown) {
    onAction?.(new CustomEvent<unknown>("action", { detail: value }));
  }

  function handlePopoverChange(e: Event) {
    isPopoverVisible = (e as CustomEvent<{ open?: boolean }>).detail?.open ?? false;
  }
</script>

<button
  bind:this={rowRef}
  onclickcapture={handleClickCapture}
  onkeydown={handleKeydown}
  use:popover={{
    placement: isOptionGroupRow ? Placement.RightStart : Placement.Right,
    offsetInPx: 12,
    triggerMethod: [PopoverTriggerMethod.HOVER, PopoverTriggerMethod.CLICK],
    content: item.secondStepComponent?.component,
    isSecondary: true,
    componentProps: {
      onSelect: handleSelect,
      onAction: handleAction,
      ...item.secondStepComponent?.props
    },
    groupId: "contextMenuPopoverSecondaryScreen",
    id: "contextMenuPopoverSecondaryScreen",
    classForHoverDismissal: "contextmenuitem"
  }}
  onchange={handlePopoverChange}
  class={cn(
    "contextmenuitem flex items-center gap-2.5 justify-between hover:bg-bgs3 rounded-md",
    {
      "w-full": isOptionGroupRow,
      "p-1.5": size === Size.sm,
      "p-2": size === Size.md,
      "px-3 py-2": size === Size.lg,
      "bg-bgs3": isPopoverVisible
    }
  )}
  data-context-menu-item-id={item.value}
>
  <ContextMenuItemBase {item} {parentBgIndex} />
</button>
