<script lang="ts">
  import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";
  import BoxButton from "@21n/ui/elements/button/BoxButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { setRightPanelCollapsed } from "@nucleum/features/records/right-panel-collapse";
  import RightPanelDesignMark from "@nucleum/features/records/RightPanelDesignMark.svelte";
  import PanelViewTabs from "@nucleum/features/records/PanelViewTabs.svelte";
  import type { RightPanelDesign } from "@nucleum/features/records/right-panel-design.svelte";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import { cn } from "@21n/ui/environment/presentation";
  import { Variants } from "@iterbar/svelte";

  let {
    panels,
    views,
    extraView = undefined,
    onCloseExtraView = undefined,
    isCollapsible = true
  }: {
    panels: (IToggleItem & { label?: string })[];
    /** The same views the keyboard switches between. */
    views: ContextZoneViews;
    /**
     * An open view that the switcher does not list, such as Side note or
     * Properties from the menu. It shows as the selected item, with a button
     * beside it that closes it.
     */
    extraView?: ISelectItem;
    /** Closes the extra view, back to the panel's first view. */
    onCloseExtraView?: () => void;
    /** Offers the button that hides the right panel; objectives keep theirs shown. */
    isCollapsible?: boolean;
  } = $props();

  const items = $derived<ISelectItem[]>([
    ...panels.map((panel) => ({
      value: String(panel.value),
      label: panel.label ?? panel.tooltip ?? String(panel.value),
      icon: panel.icon
    })),
    ...(extraView ? [extraView] : [])
  ]);
</script>

{#snippet closeButton()}
  {#if extraView && onCloseExtraView}
    <div
      class="flex items-center justify-center w-10 h-10 shrink-0 app-framed:w-auto app-framed:h-auto"
    >
      <BoxButton
        icon="cross"
        tooltip={`Close ${extraView.label ?? ""}`.trim()}
        ariaLabel={`Close ${extraView.label ?? ""}`.trim()}
        size={Size.sm}
        testId="resource-panel-close-view"
        onclick={onCloseExtraView}
      />
    </div>
  {/if}
{/snippet}

{#snippet collapseButton()}
  {#if isCollapsible}
    <div
      class="flex items-center justify-center w-10 h-10 shrink-0 app-framed:w-auto app-framed:h-auto"
    >
      <BoxButton
        icon="ph:sidebar"
        tooltip="Hide right panel"
        ariaLabel="Hide right panel"
        size={Size.sm}
        testId="resource-panel-collapse"
        onclick={() => setRightPanelCollapsed(true)}
      />
    </div>
  {/if}
{/snippet}

{#snippet header(design: RightPanelDesign)}
  {@const selected = extraView ? String(extraView.value) : views.active}
  <nav
    class={cn("flex w-full items-center justify-between gap-2 shrink-0", {
      "pl-2 h-10 min-h-10 border-b border-brs2 app-framed:h-16 app-framed:min-h-16 app-framed:px-2":
        design === "current",
      "h-14 min-h-14 px-5 pt-2": design === "canvas",
      "h-16 min-h-16 px-3": design === "cards",
      "h-16 min-h-16 px-4 gap-3": design === "sheet"
    })}
    aria-label="Resource views"
    data-testid="resource-panel-header"
  >
    <div
      class={cn("flex items-center gap-1 min-w-0 h-full", {
        "flex-1": design === "sheet"
      })}
    >
      {#if design === "canvas" || design === "sheet"}
        <PanelViewTabs
          options={items}
          {selected}
          look={design === "canvas" ? "text" : "segmented"}
          onSelect={(value) => views.select(value)}
        />
      {:else}
        <BoxSwitcher
          options={items}
          {selected}
          onSelect={(event) => {
            if (event.detail !== undefined) views.select(String(event.detail));
          }}
          isExpandOnActiveForIcon={true}
          isTablist={true}
          ariaLabel="Views"
        />
      {/if}
      {@render closeButton()}
    </div>
    {@render collapseButton()}
  </nav>
{/snippet}

{#snippet currentDesign()}
  <RightPanelDesignMark design="current" />
  {@render header("current")}
{/snippet}

{#snippet canvasDesign()}
  <RightPanelDesignMark design="canvas" />
  {@render header("canvas")}
{/snippet}

{#snippet cardsDesign()}
  <RightPanelDesignMark design="cards" />
  {@render header("cards")}
{/snippet}

{#snippet sheetDesign()}
  <RightPanelDesignMark design="sheet" />
  {@render header("sheet")}
{/snippet}

{#if $shape.isFramed}
  <Variants
    slot="resource-panel-design"
    variants={{
      cards: { snippet: cardsDesign },
      canvas: { snippet: canvasDesign },
      sheet: { snippet: sheetDesign },
      current: { snippet: currentDesign }
    }}
    descriptions={{
      cards: "After Linear: pill tabs, each section its own rounded card with a header row and a label and value list",
      canvas: "After Craft: panel on the app background beside a raised body, text tabs, uppercase labels, icon lists",
      sheet: "After Airtable and Asana: one elevated sheet, full-width segmented tabs, form rows, side note as a composer",
      current: "Today's panel, for comparison"
    }}
    default="cards"
  />
{:else}
  {@render header("current")}
{/if}
