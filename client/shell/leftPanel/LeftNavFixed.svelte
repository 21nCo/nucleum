<svelte:options runes={true} />

<script lang="ts">
  import { fromAction } from "svelte/attachments";
  import type { Snippet } from "svelte";
  import AppMenuSwitcher from "@nucleum/shell/leftPanel/appMenuSwitcher/AppMenuSwitcher.svelte";
  import { LayoutContext } from "@nucleum/shell/layout-mode.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import LeftBottomBar from "@nucleum/shell/leftPanel/LeftBottomBar.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import { popover, tooltip } from "@21n/ui/actions/popover.action";
  import { PopoverTriggerMethod } from "@21n/ui/actions/popover.type";
  import LeftNavSettingsPopover from "@nucleum/shell/leftPanel/LeftNavSettingsPopover.svelte";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import { onMount } from "svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";

  let {
    isRounded = false,
    panel,
    offlineStatus = undefined
  }: {
    isRounded?: boolean;
    panel?: Snippet;
    /** Sync/offline status slot rendered above the left-nav bottom bar. */
    offlineStatus?: Snippet<[{ isIconOnly?: boolean }]>;
  } = $props();
  const dev_mixedPanel = false;
  let isHideMenuLabels = $state(
    uiState.getState(UIState.hideLeftNavMenuLabels, {
      scope: UIStateScope.DAP
    })
  );
  const isEnableAppMenuCustomization = false;

  onMount(() => {
    const unsubscribe = uiState.subscribe(() => {
      isHideMenuLabels = uiState.getState(UIState.hideLeftNavMenuLabels, {
        scope: UIStateScope.DAP
      });
    });

    return () => {
      unsubscribe?.();
    };
  });

  function handleToggleMenuLabels(): void {
    uiState.setState(UIState.hideLeftNavMenuLabels, !isHideMenuLabels, {
      scope: UIStateScope.DAP
    });
  }

  function handleLeftNavKeyDown(event: KeyboardEvent) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleToggleMenuLabels();
    }
  }
</script>

<div
  class={cn(
    "leftnav flex justify-center items-center h-full",
    !$appStore.currentComponent?.panel && {
      // "w-[5.5rem] min-w-[5.5rem]": !isHideMenuLabels,
      // "w-[3.5rem] min-w-[3.5rem]": isHideMenuLabels,
      "ml-2": isRounded,
      "border--r border-r-brs2": !isRounded
    }
  )}
>
  <div
    class={cn(
      "app-chrome flex items-center justify-center h-full w-full bg-bgs2",
      $appStore.currentComponent?.panel && {
        "rounded-lg border-none": isRounded,
        "border-r border-chrome-line app-framed:border-r-0 [&:not(:has([data-side-panel]))]:border-r-0":
          !isRounded
      }
    )}
  >
    <div
      data-chrome-icons
      data-testid="leftnav-sidebar-toggle"
      aria-label="Toggle sidebar width"
      class={cn(
        "app-chrome relative flex flex-col items-center justify-between overflow-auto bg-bgs2",
        {
          "w-[5.5rem] min-w-[5.5rem] !cursor-w-resize": !isHideMenuLabels,
          "w-[3.5rem] min-w-[3.5rem] !cursor-e-resize": isHideMenuLabels
        },
        (!dev_mixedPanel || !$appStore.currentComponent?.panel) && {
          "rounded-lg border-none": isRounded,
          "border-r border-chrome-line app-framed:border-r-0": !isRounded
        }
      )}
      role="button"
      tabindex="0"
      onclick={handleToggleMenuLabels}
      onkeydown={handleLeftNavKeyDown}
      style={isRounded ? "height: calc(100% - 1rem);" : "height:100%"}
    >
      <UnstyledButton
        type="button"
        aria-label="Toggle sidebar width"
        tabindex={-1}
        class={cn("absolute inset-y-0 right-0 z-10 w-3 bg-transparent", {
          "cursor-w-resize": !isHideMenuLabels,
          "cursor-e-resize": isHideMenuLabels
        })}
        onclick={(event) => {
          event.stopPropagation();
          handleToggleMenuLabels();
        }}
      />
      <div class="w-full flex flex-col gap-8 overflow-auto pt-3">
        <div
          class={cn(
            "flex flex-col gap-3 items-center w-full overflow-auto cursor-default transition-all duration-300",
            {
              "p-2": !isHideMenuLabels
            }
          )}
          role="group"
        >
          <AppMenuSwitcher
            parentBackgroundIndex={1}
            layoutContext={LayoutContext.THIN_WITH_LABEL}
          />
          {#if isEnableAppMenuCustomization}
            <div
              class="flex justify-center items-center w-full mt-2"
              use:tooltip={{
                text: "Menu settings"
              }}
              role="presentation"
            >
              <UnstyledButton
                data-testid="leftnav-settings"
                class="w-8 h-8 rounded-full flex items-center justify-center hover:bg-bgs3 transition-colors duration-200"
                {@attach fromAction(popover, () => ({
                  content: LeftNavSettingsPopover,
                  id: "leftnav-settings-popover",
                  placement: Placement.Right,
                  triggerMethod: [PopoverTriggerMethod.CLICK],
                  offsetInPx: 10
                }))}
                onclick={(event) => {
                  event.stopPropagation();
                }}
              >
                <Icon
                  icon="more-outline-horizontal"
                  size={Size.md}
                  class="text-fgs3"
                />
              </UnstyledButton>
            </div>
          {/if}
        </div>
      </div>
      <div class="w-full flex flex-col gap-2 items-center">
        {@render offlineStatus?.({ isIconOnly: true })}
        <LeftBottomBar />
      </div>
    </div>
    {@render panel?.()}
  </div>
</div>
