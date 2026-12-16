<script lang="ts">
  import BoxSwitcher from "@21n/ui/elements/switcher/BoxSwitcher.svelte";
  import BoxButton from "@21n/ui/elements/button/BoxButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { ISelectItem } from "@21n/ui/elements/select/select.type";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { ContextZoneViews } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { setRightPanelCollapsed } from "@nucleum/features/records/right-panel-collapse";
  import RightPanelFrameMark from "@nucleum/features/records/RightPanelFrameMark.svelte";
  import type { RightPanelFrame } from "@nucleum/features/records/right-panel-frame";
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

{#snippet header(frame: RightPanelFrame)}
  <nav
    class={cn(
      "flex w-full items-center justify-between gap-2 pl-2 h-10 min-h-10 shrink-0 app-framed:h-16 app-framed:min-h-16 app-framed:px-2",
      frame === "line" && "border-b border-brs2",
      frame === "open" && "app-framed:px-4"
    )}
    aria-label="Resource views"
    data-testid="resource-panel-header"
  >
    <div class="flex items-center gap-1 min-w-0 h-full">
      <BoxSwitcher
        options={items}
        selected={extraView ? extraView.value : views.active}
        onSelect={(event) => {
          if (event.detail !== undefined) views.select(String(event.detail));
        }}
        isExpandOnActiveForIcon={true}
        isTablist={true}
        isTrackFilled={frame !== "open"}
        ariaLabel="Views"
      />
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
    </div>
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
  </nav>
{/snippet}

{#snippet lineFrame()}
  <RightPanelFrameMark frame="line" />
  {@render header("line")}
{/snippet}

{#snippet openFrame()}
  <RightPanelFrameMark frame="open" />
  {@render header("open")}
{/snippet}

{#snippet cardFrame()}
  <RightPanelFrameMark frame="card" />
  {@render header("card")}
{/snippet}

{#if $shape.isFramed}
  <Variants
    slot="resource-panel-frame"
    variants={{
      line: { snippet: lineFrame },
      open: { snippet: openFrame },
      card: { snippet: cardFrame }
    }}
    descriptions={{
      line: "Dividers beside the panel and under its switcher, as now",
      open: "No dividers: the panel sits on the page, with switcher chips on no track",
      card: "The panel is an inset rounded card that holds its switcher"
    }}
    default="line"
  />
{:else}
  {@render header("line")}
{/if}
