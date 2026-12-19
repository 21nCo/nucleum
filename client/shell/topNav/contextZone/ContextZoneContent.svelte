<svelte:options runes={true} />

<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import {
    contextZone,
    getContextZonePane,
    type ContextZoneViews
  } from "@nucleum/shell/topNav/contextZone/context-zone";

  let {
    children,
    views = undefined,
    fallbackViews = undefined,
    surface = undefined,
    title = undefined,
    isTitleHidden = false,
    isNested = false,
    hostTitle = undefined,
    aboveTitle = undefined,
    onNestedBack = undefined,
    onCloseEditMode = undefined,
    fallback = undefined,
    isInlineFallback = true
  }: {
    /** Controls shown in the top bar context zone for this pane. */
    children: Snippet;
    /** Views the keyboard can move between while this entry shows. */
    views?: ContextZoneViews;
    /**
     * Views the keyboard moves between while this entry shows, used only
     * when no page switcher on this pane registers views.
     */
    fallbackViews?: ContextZoneViews;
    /** Background class of the context tab, matching the page below. */
    surface?: string;
    /** Replaces the page identity's title while this entry shows. */
    title?: Snippet;
    /** Hides the page identity's title while this entry shows. */
    isTitleHidden?: boolean;
    /** Shows after the pane's host entry, such as its space, not in place of it. */
    isNested?: boolean;
    /** Compact title on its own row above a nested entry's title. */
    hostTitle?: Snippet;
    /** Small row above this entry's title, such as an objective's parents. */
    aboveTitle?: Snippet;
    /** Steps back from a nested entry shown after this one. */
    onNestedBack?: () => void;
    /** Leaves edit mode; set only while the page is in edit mode. */
    onCloseEditMode?: () => void;
    /** Renders in place of `children` when no top bar hosts the zone. */
    fallback?: Snippet;
    /** Renders the controls in place when no top bar hosts the zone. */
    isInlineFallback?: boolean;
  } = $props();

  const pane = getContextZonePane();
  const isHosted = contextZone.isHosted;

  /**
   * Copies of the props the top bar registration reads, so its getters no
   * longer re-run this pane's own deriveds after the pane unmounts, such as
   * a node page unmounting as Minimize returns to a space. The copied
   * snippets still read live state when they render.
   */
  let shownContent = $state.raw(untrack(() => children));
  let shownViews = $state.raw(untrack(() => views));
  let shownFallbackViews = $state.raw(untrack(() => fallbackViews));
  let shownSurface = $state.raw(untrack(() => surface));
  let shownTitle = $state.raw(untrack(() => title));
  let shownIsTitleHidden = $state.raw(untrack(() => isTitleHidden));
  let shownIsNested = $state.raw(untrack(() => isNested));
  let shownHostTitle = $state.raw(untrack(() => hostTitle));
  let shownAboveTitle = $state.raw(untrack(() => aboveTitle));
  let shownOnNestedBack = $state.raw(untrack(() => onNestedBack));
  let shownOnCloseEditMode = $state.raw(untrack(() => onCloseEditMode));
  $effect.pre(() => {
    shownContent = children;
    shownViews = views;
    shownFallbackViews = fallbackViews;
    shownSurface = surface;
    shownTitle = title;
    shownIsTitleHidden = isTitleHidden;
    shownIsNested = isNested;
    shownHostTitle = hostTitle;
    shownAboveTitle = aboveTitle;
    shownOnNestedBack = onNestedBack;
    shownOnCloseEditMode = onCloseEditMode;
  });

  $effect(() => {
    if (!$isHosted) return;
    return contextZone.register(pane, {
      get content() {
        return shownContent;
      },
      get views() {
        return shownViews;
      },
      get fallbackViews() {
        return shownFallbackViews;
      },
      get surface() {
        return shownSurface;
      },
      get title() {
        return shownTitle;
      },
      get isTitleHidden() {
        return shownIsTitleHidden;
      },
      get isNested() {
        return shownIsNested;
      },
      get hostTitle() {
        return shownHostTitle;
      },
      get aboveTitle() {
        return shownAboveTitle;
      },
      get onNestedBack() {
        return shownOnNestedBack;
      },
      get onCloseEditMode() {
        return shownOnCloseEditMode;
      }
    });
  });
</script>

{#if !$isHosted && isInlineFallback}
  {#if fallback}
    {@render fallback()}
  {:else}
    {@render children()}
  {/if}
{/if}
