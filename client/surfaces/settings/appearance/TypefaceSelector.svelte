<script lang="ts">
  import { get } from "svelte/store";
  import { Orientation, Placement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import FormControlLabel from "@21n/ui/elements/text/formLabel/FormControlLabel.svelte";
  import { popover } from "@21n/ui/actions/popover.action";
  import { isExtensionEnvironment } from "@21n/shared-utils/browser-environment";
  import {
    keepPickedTypeface,
    requestTypeface
  } from "@nucleum/shell/layers/themeLayer/font-loader";
  import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
  import {
    isFeaturedTypeface,
    quoteTypeface,
    resolveDeviceTypefaceStack
  } from "@nucleum/shared-state/appearance/typeface";
  import TypefaceDropdown from "./TypefaceDropdown.svelte";
  import { deviceFontFamilies } from "./device-fonts";
  import account from "@nucleum/client/runtime/account/account.store";
  import appearance from "@nucleum/shared-state/appearance/appearance.store";
  import type {
    PendingTypeface,
    TypefacePreference
  } from "@nucleum/shared-state/appearance/appearance.type";

  let {
    value,
    label,
    preference = "typeface",
    parentBackgroundIndex = 1,
    size = Size.sm,
    onSelect
  }: {
    value: string;
    label: { label: string; orientation: Orientation };
    preference?: TypefacePreference;
    parentBackgroundIndex?: number;
    size?: Size.md | Size.sm;
    onSelect?: (event: CustomEvent<string>) => void | Promise<{ ok: boolean }>;
  } = $props();

  let isOpen = $state(false);
  let trigger = $state<HTMLDivElement>();
  const family = $derived(
    $appearance.pendingTypefaces?.[preference]?.saved?.family ?? (value || DEFAULT_TYPEFACE)
  );
  const isFeatured = $derived(isFeaturedTypeface(family));
  const isMissing = $derived(
    !isFeatured && $deviceFontFamilies?.every(
      (name) => name.toLowerCase() !== family.toLowerCase()
    ) === true
  );
  const isAvailabilityUnknown = $derived(
    !isFeatured && $deviceFontFamilies === undefined
  );
  const selectedLabel = $derived(
    isMissing ? `${family} (not on this device)` : family
  );
  const unknownStatus = "(availability unknown)";

  $effect(() => {
    if (isFeatured) requestTypeface(family);
  });

  /** Calls `onEnd` once the account state is no longer that of the current session. */
  function watchSessionEnd(onEnd: () => void) {
    const session = account.get();
    return account.subscribe((current) => {
      if (current?.userId !== session?.userId || current?.dataMode !== session?.dataMode) onEnd();
    });
  }

  /**
   * Confirms the latest choice for this preference once its files are kept and
   * the preference is written. A device font has no files to keep. The pick
   * survives closing the picker, but not the end of its session.
   */
  async function selectTypeface(name: string) {
    const target = preference;
    const confirm = onSelect;
    const event = new CustomEvent<string>("select", { detail: name });
    const markedFamily = family;
    const latestPick = () => get(appearance).pendingTypefaces?.[target];
    const pick: PendingTypeface = { family: name, saved: latestPick()?.saved };
    appearance.setPendingTypeface(target, pick);
    const stopWatching = watchSessionEnd(() => {
      if (latestPick() === pick) appearance.setPendingTypeface(target);
    });
    try {
      if (isFeaturedTypeface(name) && !isExtensionEnvironment()) await keepPickedTypeface(name);
      if (latestPick() !== pick) return;
      const saved = (pick.saved ??= { family: markedFamily });
      appearance.setPendingTypeface(target, pick);
      const result = await Promise.resolve(confirm?.(event)).catch(() => undefined);
      if (result?.ok) saved.family = name;
      const latest = latestPick();
      appearance.setPendingTypeface(target, latest === pick ? undefined : latest);
    } finally {
      stopWatching();
    }
  }

  function close() {
    trigger?.dispatchEvent(new CustomEvent("hide"));
    trigger?.querySelector("button")?.focus();
  }
</script>

<div class="relative flex flex-col gap-1">
  {#if label.label}
    <FormControlLabel props={label} />
  {/if}
  <div
    bind:this={trigger}
    class:ph-no-capture={!isFeatured}
    class:ph-mask={!isFeatured}
    use:popover={{
      content: TypefaceDropdown,
      placement: Placement.BottomCenter,
      isSpanToTriggerWidth: true,
      id: "typeface-selector-popover",
      componentProps: {
        selectedValue: () => family,
        pendingValue: () => $appearance.pendingTypefaces?.[preference]?.family,
        size,
        onSelect: selectTypeface,
        onClose: close
      }
    }}
    onchange={(event) => {
      isOpen = event instanceof CustomEvent && event.detail?.open === true;
    }}
  >
    <Button
      {size}
      parentBgIndex={parentBackgroundIndex}
      style={ButtonStyle.OUTLINED}
      justifyContent="between"
      isExpandToFullWidth
      ariaLabel={`${label.label}: ${selectedLabel}${isAvailabilityUnknown ? ` ${unknownStatus}` : ""}`}
      ariaHaspopup="dialog"
      ariaExpanded={isOpen}
      testId="typeface-picker"
    >
      <span
        class="min-w-0 truncate"
        class:flex={isAvailabilityUnknown}
        class:gap-1={isAvailabilityUnknown}
        data-device-typeface-preview={isFeatured ? undefined : ""}
        style:font-family={isFeatured
          ? quoteTypeface(family)
          : resolveDeviceTypefaceStack(family)}
      >
        {#if isAvailabilityUnknown}
          <span class="truncate">{selectedLabel}</span>
          <span class="shrink-0">{unknownStatus}</span>
        {:else}
          {selectedLabel}
        {/if}
      </span>
      <Icon icon={isOpen ? "chevron-up" : "chevron-down"} size={Size.sm} />
    </Button>
  </div>
</div>
