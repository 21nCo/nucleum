<script lang="ts">
  import { elementPlatform as context } from "@21n/ui/environment/element-environment.store";
  import { AvatarType, type IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
  import { avatarEmojiText, avatarIconText } from "@21n/ui/elements/avatarPicker/avatar-code";
  import { resolveIconAvatar } from "@21n/ui/elements/avatarPicker/icon-avatar";
  import {
    ensureMaterialSymbolsFont,
    ensureNotoColorEmojiFont
  } from "@21n/ui/elements/avatarPicker/material-symbols-font";
  import PhosphorIcon from "@21n/ui/elements/avatarPicker/PhosphorIcon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import "@fontsource/noto-color-emoji";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { getElementFileHost } from "@21n/ui/hosts/file-host";
  let {
    avatar,
    isHoverDisabled = true,
    isHoverEnabled = false,
    size,
    dev_iOSTempRatingFallback = false
  }: any = $props();
  const fontSize = $derived.by(() =>
    typeof size === "number"
      ? `${size}px`
      : size === Size.lg
        ? "1.5rem"
        : size === Size.md
          ? "1.25rem"
          : "1rem"
  );
  const FileRenderer = getElementFileHost()?.renderer;
  const iconAvatar = $derived(
    avatar && typeof avatar === "object" && avatar.type === AvatarType.ICON
      ? resolveIconAvatar(avatar)
      : undefined
  );
  /** Phosphor name whose icon data could not be drawn (offline or unknown). */
  let unavailablePhosphorName = $state<string>();
  const materialText = $derived.by(() => {
    if (iconAvatar?.kind === "material") return iconAvatar.text;
    if (
      iconAvatar?.kind === "phosphor" &&
      unavailablePhosphorName === iconAvatar.name
    ) {
      return avatarIconText(avatar?.code) || undefined;
    }
    return undefined;
  });
  $effect(() => {
    if (materialText) ensureMaterialSymbolsFont();
  });
  $effect(() => {
    if (avatar && typeof avatar === "object" && avatar.type === AvatarType.EMOJI) {
      ensureNotoColorEmojiFont();
    }
  });

  function handleMouseEnter(e: any) {
    if (isHoverDisabled) return;
    const target = e.target as HTMLElement;
    if (target instanceof HTMLImageElement) {
      target.classList.add("h-40");
      target.classList.add("w-40");
      target.classList.add("aspect-square");
    } else target.style.fontSize = "3rem";
  }
  function handleMouseLeave(e: any) {
    if (isHoverDisabled) return;
    const target = e.target as HTMLElement;
    if (target instanceof HTMLImageElement) {
      target.classList.remove("h-40");
      target.classList.remove("w-40");
      target.classList.remove("aspect-square");
    } else target.style.fontSize = fontSize;
  }
</script>

{#if avatar && typeof avatar === "object"}
  {#if "file" in avatar && avatar.file}
    {#if FileRenderer}
      <FileRenderer
        id={avatar.file}
        class={cn(isHoverEnabled && "hover:scale-[1.2] transition-transform", {
          "w-4 h-4": size === Size.sm,
          "w-6 h-6": size === Size.md,
          "w-8 h-8": size === Size.lg,
          [`w-[${size}px] h-[${size}px]`]: typeof size === "number"
        })}
      />
    {/if}
    <!-- <img
    src={avatar.file}
    alt={avatar.name}
    class={cn(isHoverEnabled && "hover:scale-[1.2] transition-transform")}
  /> -->
  {:else if avatar.type === AvatarType.ICON && iconAvatar}
    {#if dev_iOSTempRatingFallback}
      <Icon icon="star" isFilled={avatar.isFilled} />
    {:else}
      <span
        class={cn(
          "inline-flex items-center justify-center leading-none",
          isHoverEnabled && "hover:scale-[1.2] transition-transform"
        )}
        style:color={avatar?.color !== "bw" ? avatar?.color : ""}
        style:font-size={fontSize}
        data-avatar-icon={iconAvatar.kind}
      >
        {#if iconAvatar.kind === "phosphor"}
          {@const phosphorName = iconAvatar.name}
          <PhosphorIcon
            name={phosphorName}
            weight={avatar?.isFilled ? "fill" : "regular"}
            class={materialText ? "hidden" : ""}
            onavailability={(isAvailable) => {
              if (isAvailable) {
                if (unavailablePhosphorName === phosphorName) {
                  unavailablePhosphorName = undefined;
                }
              } else {
                unavailablePhosphorName = phosphorName;
              }
            }}
          />
        {/if}
        {#if materialText}
          <span
            class="material-symbols-rounded"
            style:font-variation-settings={`'FILL' ${
              avatar?.isFilled ? 1 : 0
            }, 'wght' 400, 'GRAD' 0, 'opsz' 20`}
            style:font-size={fontSize}
          >
            {materialText}
          </span>
        {/if}
      </span>
    {/if}
  {:else if avatar.type === AvatarType.EMOJI && avatar.code}
    <span
      class={cn(
        $context.os !== "IOS" &&
          $context.os !== "MACOS" &&
          "noto-color-emoji-mod",
        isHoverEnabled && "hover:scale-[1.2] transition-transform"
      )}
      style="font-size: {fontSize};"
    >
      {avatarEmojiText(avatar.code)}
    </span>
  {/if}
{/if}

