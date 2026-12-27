<script module lang="ts">
  /** How many open drawers currently hold each background element inert. */
  const inertHolds = new WeakMap<HTMLElement, number>();
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  import modalEvent from "@nucleum/shell/overlays/modal.store";
  import { confirmationNotification } from "@nucleum/shared-state/notifications/notification.store";
  import ModalBackdrop from "@21n/ui/elements/modal/ModalBackdrop.svelte";
  import {
    focusableElements,
    focusTrap as trapFocus
  } from "@21n/ui/actions/focus-trap.action";
  import { generateUID } from "@21n/shared-utils/legacy-id";
  import { Size } from "@21n/ui/elements/size.enum";
  import { Orientation, Placement } from "@21n/ui/elements/direction.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import appearance from "@nucleum/shared-state/appearance/appearance.store";
  import ColorLayer from "@nucleum/shell/layers/themeLayer/ColorLayer.svelte";
  import { requireResourceActionHost } from "@nucleum/shared-state/resources/resource-action-host";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { resolveModalOnFront } from "@21n/ui/actions/interaction-dom";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import view from "@21n/ui/environment/view.store";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import context from "@nucleum/client/runtime/context.store";
  import { OperatingSystem } from "@nucleum/client/runtime/context.type";
  import { KeyboardKey } from "@21n/ui/elements/keyboard/keyboard.type";
  import { RAISED_TOASTS_ID } from "@nucleum/shell/overlays/raised-toasts";
  import { RIGHT_DRAWER_CLASSES } from "@21n/theme/right-drawer.js";
  let {
    index = 0,
    show = $bindable(true),
    title = "",
    isShowOverlay = true,
    alignment = Placement.Center,
    isDismissable = true,
    isUseDialog = false,
    size = Size.md,
    orientation = Orientation.Vertical,
    hasCantileverButtons = false,
    isDynamicSize = false,
    id = generateUID(),
    children = undefined
  }: {
    index?: number;
    show?: boolean;
    title?: string;
    isShowOverlay?: boolean;
    alignment?: Placement;
    isDismissable?: boolean;
    isUseDialog?: boolean;
    size?: Size;
    orientation?: Orientation;
    hasCantileverButtons?: boolean;
    isDynamicSize?: boolean;
    id?: string;
    children?: Snippet | undefined;
  } = $props();
  let dialog = $state<HTMLDialogElement | undefined>();
  let focusTrap = $state<HTMLDivElement | undefined>();
  $effect(() => {
    if (show && dialog && !dialog.open) {
      dialog.showModal();
    }
  });

  /**
   * This is triggered when the overlay is clicked.
   *
   * @param event
   */
  const overlayClicked = (event: any) => {
    if (
      (event.target.nodeName === "DIALOG" ||
        event.target?.classList?.contains("pop-overlay") ||
        event.target?.classList?.contains("popover") ||
        event.target?.id === id) &&
      isDismissable
    ) {
      close();
    }
  };

  function close() {
    const frontModal = resolveModalOnFront();
    logger.log({ at: "Modal.svelte close", id, frontModal });
    confirmationNotification.reset();
    if (frontModal?.id?.includes("-resource")) {
      requireResourceActionHost().close({ accessMode: AccessMode.PAGE });
    }
    if (!frontModal || id != frontModal?.id) return;
    show = false;
    modalEvent.hide(id, "Modal.svelte");
  }

  /**
   * This is to prevent the dialog from closing when the user presses `Escape` key from any input element inside the dialog.
   * @param e
   */
  function handleClose(e: any) {
    void e;
    dialog?.showModal();
  }

  /** The shared containers that popovers render into. */
  function popoverContainers() {
    return ["popovers", "secondary-popovers"]
      .map((containerId) => document.getElementById(containerId))
      .filter((container): container is HTMLElement => !!container);
  }

  /** Popovers rendered into the shared popover containers. */
  function popoverElements() {
    return popoverContainers()
      .flatMap((container) => [...container.children])
      .filter(
        (element): element is HTMLElement => element instanceof HTMLElement
      );
  }

  /**
   * Containers that stay live behind a drawer, so the popovers and tooltips it
   * opens work and the toasts raised above it stay usable.
   */
  const LIVE_CONTAINER_IDS = [
    "popovers",
    "secondary-popovers",
    "tooltips",
    RAISED_TOASTS_ID
  ];

  function setInert(element: HTMLElement, isInert: boolean) {
    element.inert = isInert;
    element.toggleAttribute("inert", isInert);
  }

  /**
   * Holds `element` inert for one drawer. An element already inert for another
   * reason is left alone; returns whether this drawer took a hold.
   */
  function holdInert(element: HTMLElement) {
    const holds = inertHolds.get(element) ?? 0;
    if (!holds && element.hasAttribute("inert")) return false;
    inertHolds.set(element, holds + 1);
    setInert(element, true);
    return true;
  }

  /** Releases one drawer's hold, restoring `element` when none remain. */
  function releaseInert(element: HTMLElement) {
    const holds = (inertHolds.get(element) ?? 1) - 1;
    if (holds > 0) {
      inertHolds.set(element, holds);
      return;
    }
    inertHolds.delete(element);
    setInert(element, false);
  }

  /**
   * Makes the app behind `overlay` inert: every sibling of it and of its
   * ancestors, except the live popover and tooltip containers, the toasts
   * raised above the modal layer and modals opened above it. Returns the
   * elements it made inert.
   */
  function inertBackground(overlay: HTMLElement) {
    const changed: HTMLElement[] = [];
    for (
      let node: HTMLElement = overlay;
      node.parentElement && node.parentElement !== document.documentElement;
      node = node.parentElement
    ) {
      for (const sibling of node.parentElement.children) {
        const isAbove =
          sibling.matches("[data-blank-modal]") &&
          !!(
            overlay.compareDocumentPosition(sibling) &
            Node.DOCUMENT_POSITION_FOLLOWING
          );
        if (
          sibling === node ||
          !(sibling instanceof HTMLElement) ||
          LIVE_CONTAINER_IDS.includes(sibling.id) ||
          isAbove
        )
          continue;
        if (holdInert(sibling)) changed.push(sibling);
      }
    }
    return changed;
  }

  /**
   * Keeps the app behind a right-side drawer non-interactive while the drawer
   * is the front modal. The app behind it and popovers already open are made
   * inert, so they take no focus or pointer input; the popover containers stay
   * live for the popovers the drawer opens. Focus enters the drawer and, on
   * close, returns to the opener or, when the opener is gone, to the modal
   * left on front, else to the control marked `data-drawer-focus-fallback` (the
   * Account & settings button), else to the first control of the app that takes
   * focus. The toasts raised above the modal layer share the drawer's scope.
   * Keys from the drawer and its popovers reach their own handlers first; then
   * Tab cycles through them unless a control handled it, and keys other than
   * `Escape` stop before document and window listeners. Keys from outside them
   * are blocked, and Tab is pulled back in.
   */
  function isolateDrawer(node: HTMLElement) {
    const trap = trapFocus(node);
    trap.release();
    const background = popoverElements();
    const heldPopovers = background.filter(holdInert);
    const inertApp = node.parentElement
      ? inertBackground(node.parentElement)
      : [];
    const raisedToasts = () => {
      const host = document.getElementById(RAISED_TOASTS_ID);
      return host ? [host] : [];
    };
    const owned = () => [
      node,
      ...popoverElements().filter((popover) => !background.includes(popover)),
      ...raisedToasts()
    ];
    const isOwned = (target: EventTarget | null) =>
      owned().some((scope) => scope.contains(target as Node));
    const isOnFront = () => resolveModalOnFront()?.id === id;
    const cycleTab = (event: KeyboardEvent, isInside: boolean) => {
      const elements = owned().flatMap(focusableElements);
      const index = isInside
        ? elements.indexOf(document.activeElement as HTMLElement)
        : -1;
      const next = event.shiftKey
        ? elements[(index <= 0 ? elements.length : index) - 1]
        : (elements[index + 1] ?? elements[0]);
      event.preventDefault();
      (next ?? node).focus();
    };
    const guardOutside = (event: KeyboardEvent) => {
      if (!isOnFront() || event.defaultPrevented || isOwned(event.target))
        return;
      if (event.key === "Tab") cycleTab(event, false);
      else if (event.key !== KeyboardKey.ESCAPE) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const keepInside = (event: KeyboardEvent) => {
      if (!isOnFront() || !isOwned(event.target)) return;
      if (event.key === "Tab" && !event.defaultPrevented) cycleTab(event, true);
      if (event.key !== KeyboardKey.ESCAPE) event.stopPropagation();
    };
    const root = document.documentElement;
    window.addEventListener("keydown", guardOutside, true);
    root.addEventListener("keydown", keepInside);
    return {
      destroy() {
        window.removeEventListener("keydown", guardOutside, true);
        root.removeEventListener("keydown", keepInside);
        for (const element of [...heldPopovers, ...inertApp])
          releaseInert(element);
        trap.destroy();
        queueMicrotask(() => {
          const active = document.activeElement;
          const isFocusKept =
            active instanceof HTMLElement &&
            active !== document.body &&
            active.isConnected &&
            !node.contains(active);
          const opener = trap.opener;
          const hasOpener = opener?.isConnected && opener !== document.body;
          if (hasOpener || isFocusKept) return;
          const front = resolveModalOnFront();
          const frontModal = front instanceof HTMLElement ? front : undefined;
          const scopes = frontModal
            ? [frontModal]
            : inertApp.filter((element) => element.isConnected);
          const controls = scopes.flatMap(focusableElements);
          const settingsButton = frontModal
            ? undefined
            : controls.find((control) =>
                control.hasAttribute("data-drawer-focus-fallback")
              );
          for (const target of [settingsButton, ...controls, frontModal]) {
            target?.focus();
            if (target && document.activeElement === target) break;
          }
        });
      }
    };
  }

  function resolveSizeClasses() {
    if (isDynamicSize) {
      return {};
    }
    return {
      "w-full h-full min-h-screen min-w-screen": size === Size.full,
      "w-[20rem] tp:w-[25rem] h-[25rem] min-h-[20rem]": size === Size.xs,
      "w-[55rem] 2k:w-[65rem] h-full dp:h-full tp:h-[60rem] vm:h-[60rem] 2k:h-full":
        orientation === Orientation.Vertical && size === Size.xxl,
      "w-[45rem] 2k:w-[55rem] h-full tp:h-[60rem] dp:h-full vm:h-[60rem]  2k:h-full":
        orientation === Orientation.Vertical && size === Size.xl,
      "w-[40rem] 2k:w-[45rem] h-9/10 vm:h-[55rem] tp:h-[55rem] 2k:h-[60rem]":
        orientation === Orientation.Vertical && size === Size.lg,
      "w-[30rem] 2k:w-[35rem] h-[40rem] 2k:h-[50rem]":
        orientation === Orientation.Vertical && size === Size.md,
      "w-[30rem] 2k:w-[35rem] h-[30rem] 2k:h-[40rem]":
        orientation === Orientation.Vertical && size === Size.sm,
      "w-[80rem] 2k:w-[110rem] h-[56rem] 2k:h-full vm:h-[80rem]":
        orientation === Orientation.Horizontal && size === Size.xxl,
      "w-[70rem] 2k:w-[100rem] h-[56rem] 2k:h-[70rem] vm:h-[70rem]":
        orientation === Orientation.Horizontal && size === Size.xl,
      "w-[60rem] 2k:w-[80rem] h-[50rem] 2k:h-[60rem]":
        orientation === Orientation.Horizontal && size === Size.lg,
      "w-[50rem] 2k:w-[60rem] h-[40rem] 2k:h-[50rem]":
        orientation === Orientation.Horizontal && size === Size.md,
      "max-w-9/10": hasCantileverButtons && !$view.isConstrainedWidth
    };
  }
</script>

{#if show}
  {#if alignment === Placement.Right && !$view.isConstrainedWidth}
    <ModalBackdrop
      {id}
      data-blank-modal={index}
      data-modal-size={size}
      onclick={overlayClicked}
      role="presentation"
    >
      <div
        id={id + "-modal"}
        data-testid={`modal-${id}`}
        data-modal-placement="right"
        role="dialog"
        aria-label={title || undefined}
        tabindex="-1"
        use:isolateDrawer
        class={cn(
          "absolute top-0 flex flex-col h-full max-w-full bg-bgs1 border-l border-brs3 shadow-xl cursor-default outline-none app-framed:top-[var(--app-shell-gap)] app-framed:h-[calc(100%-2*var(--app-shell-gap))] app-framed:border app-framed:rounded-[var(--app-panel-radius)] overflow-hidden",
          RIGHT_DRAWER_CLASSES.panel
        )}
      >
        <ColorLayer>
          {@render children?.()}
        </ColorLayer>
      </div>
    </ModalBackdrop>
  {:else}
    {@const isBlurredBg = $userPreferences.appearance?.isBlurredBgForPopups}
    <ModalBackdrop
      fillsViewport={false}
      class={cn(
        "w-screen h-screen",
        {
          "inset-0 m-auto flex justify-center items-center":
            alignment === Placement.Center ||
            !alignment ||
            $view.isConstrainedWidth,
          "bg-opacity-0": !isShowOverlay,
          "mo:p-0 p-3": !isUseDialog && size !== Size.full
        },
        !$view.isConstrainedWidth && {
          "inset-x-0":
            alignment === Placement.TopCenter ||
            alignment === Placement.BottomCenter
        },
        isShowOverlay &&
          !isUseDialog && {
            "bg-black bg-opacity-70": !isBlurredBg,
            "backdrop-blur-xl backdrop-opacity--80 backdrop-brightness--50 backdrop-grayscale bg-fgs4 bg-opacity-50 backdrop-saturate--50":
              isBlurredBg
          }
      )}
      {id}
      data-blank-modal={index}
      data-modal-size={size}
      onclick={overlayClicked}
      role="button"
      onkeydown={() => {}}
      tabindex={0}
    >
      {#if isUseDialog}
        <dialog
          bind:this={dialog}
          id={id + "-modal"}
          data-testid={`modal-${id}`}
          onclose={(event) => {
            event.preventDefault();
            handleClose(event);
          }}
          class={cn(
            "rounded-md flex flex-col p-0 text-fgs1 shadow--bgs4 shadow-xl cw:w-full ch:h-full max-h-full",
            {
              "bg-bgs1 overlay": isShowOverlay,
              "overlay-light": isShowOverlay && !$appearance.colorScheme.isDark,
              "overlay-dark": isShowOverlay && $appearance.colorScheme.isDark,
              "bg-none shadow-lg": !isShowOverlay,
              ...resolveSizeClasses()
            }
          )}
        >
          <div bind:this={focusTrap} tabindex="-1" style="outline: none;"></div>
          <ColorLayer>
            {@render children?.()}
          </ColorLayer>
        </dialog>
      {:else}
        <div
          id={id + "-modal"}
          data-testid={`modal-${id}`}
          class={cn(
            "bg-bgs1 max-h-full cursor-default otopl:pt-12",
            {
              ...resolveSizeClasses(),
              "rounded-md otopl:bg-transparent": size !== Size.full,
              "otopl:bg-bgs1": size === Size.full,
              "mo:rounded-none": size !== Size.full && size !== Size.xs,
              "mo:w-9/10": size === Size.xs,
              "mo:w-full mo:h-full": size !== Size.xs,
              "portrait:w-full": size !== Size.xs && size !== Size.sm
            },
            !$view.isConstrainedWidth && {
              "shadow-xl cw:border-none dark:border-none border border-brs3":
                !isShowOverlay,
              "w-fit h-fit": isDynamicSize,
              "m-auto": alignment === Placement.Center || !alignment,
              "mx-auto":
                alignment === Placement.TopCenter ||
                alignment === Placement.BottomCenter,
              "mt-[12vh] mb-auto": alignment === Placement.TopCenter,
              "mt-auto": alignment === Placement.BottomCenter
            }
          )}
        >
          <ColorLayer>
            {@render children?.()}
          </ColorLayer>
        </div>
      {/if}
    </ModalBackdrop>
  {/if}
{/if}

<style>
  dialog.overlay::backdrop {
    backdrop-filter: blur(10px) grayscale(100%);
  }

  dialog.overlay-light::backdrop {
    background-color: rgba(0, 0, 0, 0.2);
  }
  dialog.overlay-dark::backdrop {
    background-color: rgba(251, 251, 251, 0.4);
  }
  dialog.bg-none::backdrop {
    background-color: transparent;
  }
</style>
