<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { resolveNodeContentLabel, resolveNodeIcon } from "@nucleum/features/memory/node/node.utils";

  /**
   * The note a clip or bookmark came from, above its link row:
   * - row: a full-width row with the parent's icon, kind and title and a
   *   chevron, for the rounded and semi styles;
   * - boxed: a full-width cell with the parent's icon tile, kind and title
   *   and a chevron, for the boxed style.
   */
  type ParentRowLook = "row" | "boxed";

  let {
    parent,
    look,
    origin = undefined
  }: {
    /** The parent as the note store resolves it, or just its id and label. */
    parent: { id: string; label?: string; contentType?: any; url?: string; [key: string]: any };
    look: ParentRowLook;
    /** The note this row sits on, recorded as where the visit came from. */
    origin?: string | undefined;
  } = $props();

  const kind = $derived<string>(
    parent.contentType ? resolveNodeContentLabel(parent.contentType) ?? "" : ""
  );
  const icon = $derived<string>(
    parent.contentType ? resolveNodeIcon(parent.contentType, parent.url) ?? "link" : "link"
  );
  const title = $derived<string>(parent.label || kind || "Parent");

  function open(event: MouseEvent) {
    navigation.resourceClickHandler(event, parent.id, origin ? { origin } : undefined);
  }
</script>

{#if look === "row"}
  <div
    class={cn("flex w-full border border-brs2 bg-bgs1 overflow-hidden", {
      "rounded-full": $shape.isRounded,
      "rounded-lg": !$shape.isRounded
    })}
  >
    <Button
      style={ButtonStyle.GHOST}
      variant={ButtonVariant.SECONDARY}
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
      <Icon icon="chevron-right" size={Size.xs} class="text-fgs3" />
    </Button>
  </div>
{:else}
  <div class="flex w-full border-b border-brs2">
    <Button
      style={ButtonStyle.GHOST}
      variant={ButtonVariant.SECONDARY}
      isBoxed={true}
      isExpandToFullWidth={true}
      tooltip={kind ? `Open ${kind.toLowerCase()}` : "Open"}
      class="!h-auto !justify-between gap-3 min-w-0 px-3 py-2"
      onclick={open}
    >
      <span class="flex items-center gap-2.5 min-w-0 text-left">
        <span
          class="flex items-center justify-center w-8 h-8 shrink-0 rounded-md bg-bgs3"
        >
          <Icon {icon} size={Size.xs} />
        </span>
        <span class="flex flex-col min-w-0">
          {#if kind}<span class="text-b4 text-fgs3">{kind}</span>{/if}
          <span class="text-b2 text-fgs1 truncate">{title}</span>
        </span>
      </span>
      <Icon icon="chevron-right" size={Size.xs} class="text-fgs3 shrink-0" />
    </Button>
  </div>
{/if}
