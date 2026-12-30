<svelte:options runes={true} />

<script lang="ts">
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import type { Snippet } from "svelte";
  import { cn } from "@21n/ui/environment/presentation";

  import { tooltip } from "@21n/ui/actions/popover.action";
  import { Action } from "@nucleum/client/config/action.enum";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import { onMount } from "svelte";

  import Icon from "@21n/ui/elements/Icon.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";

  const ACCOUNT_SETTINGS_LABEL = "Account & settings";

  let {
    action = undefined,
    isRenderProfilePicture = false,
    isSubscriber = false,
    callback = undefined,
    logo = undefined,
    profilePicture = undefined
  }: {
    action?: string;
    isRenderProfilePicture?: boolean;
    isSubscriber?: boolean;
    callback?: () => void;
    /** Product brand logo slot rendered when no action icon applies. */
    logo?: Snippet;
    /** Account avatar slot; receives the render context (e.g. "topbar"). */
    profilePicture?: Snippet<
      [
        context:
          | "cp-profile"
          | "account-settings"
          | "topbar"
          | "mobile-topbar"
      ]
    >;
  } = $props();

  let isHideMenuLabels = $state(
    uiState.getState(UIState.hideLeftNavMenuLabels, {
      scope: UIStateScope.DAP
    })
  );

  onMount(() => {
    const unsubscribe = uiState.subscribe((x) => {
      isHideMenuLabels = uiState.getState(UIState.hideLeftNavMenuLabels, {
        scope: UIStateScope.DAP
      });
    });
    return () => {
      if (unsubscribe) unsubscribe();
    };
  });

</script>

<UnstyledButton
  data-testid="topnav-account-settings"
  aria-label={ACCOUNT_SETTINGS_LABEL}
  data-drawer-focus-fallback=""
  class={cn(
    "chrome-joins-below group flex items-center h-full w-fit hover:bg-bgs3-striped border-r border-chrome-line app-framed:border-r-transparent app-framed:h-10 app-framed:rounded-(--app-control-radius)",
    !action && {
      "px-[0.72rem]": isHideMenuLabels,
      "px-[1.72rem]": !isHideMenuLabels
    },
    action && {
      "px-[1.08rem]": isHideMenuLabels,
      "px-[2.08rem]": !isHideMenuLabels
    },
    "app-framed:w-10 app-framed:px-0 app-framed:justify-center",
    {
      "app-framed:mx-2": isHideMenuLabels,
      "app-framed:mx-6": !isHideMenuLabels
    }
  )}
  onclick={() => {
    if (callback) {
      callback();
    } else {
      requireCommandHost().runAction(action ?? Action.SETTINGS);
    }
  }}
>
  {#if isRenderProfilePicture}
    <div class="px-1">
      <div
        class={cn("flex items-center gap-2 rounded-full overflow-hidden", {
          "outline-solid outline-ags1 group-hover:brightness-110": isSubscriber,
          "hover:outline-solid group-hover:outline-brs3": !isSubscriber
        })}
        use:tooltip={{
          text: ACCOUNT_SETTINGS_LABEL
        }}
      >
        {@render profilePicture?.("topbar")}
      </div>
    </div>
  {:else if action}
    <div class="flex items-center justify-center">
      <Icon icon={"settings"} />
    </div>
  {:else}
    <div class="opacity-50">
      {@render logo?.()}
    </div>
  {/if}
</UnstyledButton>
