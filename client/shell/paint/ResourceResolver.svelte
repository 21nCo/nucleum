<script lang="ts">
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import {
    availableResources,
    determineResourceType,
    isRecordId,
    isSameResource
  } from "@nucleum/datafn/resource.utils";
  import { requireActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
  import { onMount, untrack } from "svelte";
  import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
  import {
    getContextZonePane,
    isContextZoneAccessMode
  } from "@nucleum/shell/topNav/contextZone/context-zone";

  const ComponentResolver = requireActionRenderer();
  const pane = getContextZonePane();
  let {
    id,
    isFromSplitView = false,
    isSelectedRecord = false,
    componentParams = {},
    accessMode
  }: {
    id: string;
    isFromSplitView?: boolean;
    /** This in-place record is the browser's selected detail. */
    isSelectedRecord?: boolean;
    componentParams?: any;
    accessMode?: AccessMode;
  } = $props();
  let refreshId = $state<number>(new Date().getTime());
  let resolvedId = $derived(typeof id === "string" ? id : "");

  /**
   * The ID a mounted record keeps until it unmounts. While its page closes,
   * the page's own ID is already gone, but the top bar can still update the
   * record's title and views, which need the record.
   */
  function keepMountedId() {
    return untrack(() => resolvedId);
  }

  $effect(() => {
    if (
      !isRecordId(resolvedId) ||
      (!isSelectedRecord && !isContextZoneAccessMode(accessMode))
    ) {
      return;
    }
    const resource = determineResourceType(resolvedId);
    if (!availableResources.has(resource)) return;
    return contextActions.register(pane, {
      id: resolvedId,
      resource,
      resolve: () => [],
      isFallback: true
    });
  });

  onMount(() => {
    const reloadResourceHandler: EventListener = (event) => {
      onReloadResource(event as CustomEvent<{ id: string }>);
    };
    window.addEventListener("reloadResource", reloadResourceHandler);
    return () => {
      window.removeEventListener("reloadResource", reloadResourceHandler);
    };
  });

  function onReloadResource(e: CustomEvent) {
    const resource = e?.detail?.id;
    if (!resource) return;
    if (resolvedId && isSameResource(resource, resolvedId)) {
      refreshId = new Date().getTime();
    }
  }
</script>

{#if resolvedId}
  {#key refreshId + resolvedId}
    {@const mountedId = keepMountedId()}
    <ComponentResolver
      path={mountedId.split(":")[0]}
      params={{
        id: mountedId,
        isFromSplitView,
        accessMode,
        ...componentParams
      }}
    />
  {/key}
{/if}
