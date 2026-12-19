<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import ImagePreview from "@nucleum/features/memory/node/content/ImagePreview.svelte";
  import {
    resolveNodeContentLabel,
    resolveNodeIcon,
    resolveUrlPreview
  } from "@nucleum/features/memory/node/node.utils";

  /**
   * The note a clip or bookmark came from, above its link row:
   * - chip: "From" and the parent as a small bordered chip;
   * - row: a full-width row with the parent's icon, kind and title and a
   *   chevron, as a settings row;
   * - card: a card with the parent's preview image, kind and title;
   * - boxed: the boxed style's full-width cell, like the link row.
   */
  type ParentRowLook = "chip" | "row" | "card" | "boxed";

  let {
    parent,
    look
  }: {
    /** The parent as the note store resolves it, or just its id and label. */
    parent: { id: string; label?: string; contentType?: any; url?: string; [key: string]: any };
    look: ParentRowLook;
  } = $props();

  const kind = $derived<string>(
    parent.contentType ? resolveNodeContentLabel(parent.contentType) ?? "" : ""
  );
  const icon = $derived<string>(
    parent.contentType ? resolveNodeIcon(parent.contentType, parent.url) ?? "link" : "link"
  );
  const title = $derived<string>(parent.label || kind || "Parent");
  const preview = $derived<string | undefined>(
    parent.contentType ? resolveUrlPreview(parent as any) || undefined : undefined
  );

  function open(event: MouseEvent) {
    navigation.resourceClickHandler(event, parent.id);
  }
</script>

{#if look === "chip"}
  <div class="flex items-center gap-2 min-w-0">
    <span class="text-b3 text-fgs3 shrink-0">From</span>
    <Button
      style={ButtonStyle.OUTLINED}
      size={Size.sm}
      isPreventMinWidth={true}
      tooltip={kind ? `Open ${kind.toLowerCase()}` : "Open"}
      class="min-w-0 max-w-full"
      onclick={open}
    >
      <span class="flex items-center gap-1.5 min-w-0">
        <Icon {icon} size={Size.xs} />
        <span class="truncate">{title}</span>
      </span>
    </Button>
  </div>
{:else if look === "row"}
  <div
    class={cn("flex w-full border border-brs2 bg-bgs1 overflow-hidden", {
      "rounded-full": $shape.isRounded,
      "rounded-lg": !$shape.isRounded
    })}
  >
    <Button
      style={ButtonStyle.GHOST}
      variant={ButtonVariant.PRIMARY}
      isExpandToFullWidth={true}
      class="!h-auto !justify-between gap-3 px-3 py-2"
      onclick={open}
    >
      <span class="flex items-center gap-2.5 min-w-0 text-left">
        <span class="flex items-center justify-center w-7 h-7 shrink-0 rounded-full bg-bgs3">
          <Icon {icon} size={Size.xs} />
        </span>
        <span class="flex flex-col min-w-0">
          {#if kind}<span class="text-b4 text-fgs3">{kind}</span>{/if}
          <span class="text-b2 text-fgs1 truncate">{title}</span>
        </span>
      </span>
      <Icon icon="chevron-right" size={Size.xs} />
    </Button>
  </div>
{:else if look === "card"}
  <div
    class={cn("flex w-full border border-brs2 bg-bgs1 overflow-hidden shadow-sm", {
      "rounded-2xl": $shape.isRounded,
      "rounded-lg": !$shape.isRounded
    })}
  >
    <Button
      style={ButtonStyle.GHOST}
      isExpandToFullWidth={true}
      class="!h-auto !justify-start !p-0 gap-0"
      onclick={open}
    >
      <span class="flex items-stretch w-full min-w-0 text-left">
        <span class="flex items-center justify-center w-20 shrink-0 bg-bgs3 overflow-hidden">
          {#if preview}
            <ImagePreview src={preview} class="w-full h-full object-cover" />
          {:else}
            <Icon {icon} size={Size.md} />
          {/if}
        </span>
        <span class="flex flex-col justify-center gap-0.5 min-w-0 px-3 py-2.5">
          <span class="text-b4 text-fgs3">{kind ? `From this ${kind.toLowerCase()}` : "From"}</span>
          <span class="text-b2 text-fgs1 line-clamp-2">{title}</span>
        </span>
      </span>
    </Button>
  </div>
{:else}
  <div class="flex w-full h-10 border-b border-brs2">
    <Button
      style={ButtonStyle.GHOST}
      variant={ButtonVariant.PRIMARY}
      isBoxed={true}
      isExpandToFullWidth={true}
      tooltip={kind ? `Open ${kind.toLowerCase()}` : "Open"}
      class="!justify-start min-w-0 px-3"
      onclick={open}
    >
      <span class="flex items-center gap-2 min-w-0">
        <Icon {icon} size={Size.xs} />
        <span class="text-b3 text-fgs3 shrink-0">From</span>
        <span class="truncate">{title}</span>
      </span>
    </Button>
  </div>
{/if}
