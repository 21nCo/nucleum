<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import {
    flushSync,
    mount,
    unmount,
    type Component,
    type Snippet
  } from "svelte";
  import GlobalGraphUsingG6 from "@nucleum/features/memory/graph/GlobalGraphUsingG6.svelte";
  import { createGraphLoadState } from "./graph-loading.svelte";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import { rootNodeTypeList } from "@nucleum/features/memory/node/node.type";
  import {
    determineResourceAccessMode,
    removeDuplicatesFilter
  } from "@nucleum/datafn/resource.utils";

  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { resolveNodeLabelString } from "@nucleum/features/memory/node/node.utils";
  import NodeTitleLabelPart from "@nucleum/features/memory/node/title/NodeTitleLabelPart.svelte";
  import SwitchInput from "@21n/ui/elements/toggle/SwitchInput.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import Divider from "@21n/ui/elements/Divider.svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import { ColorStrength } from "@21n/theme/appearance.type";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { toSvelteStore } from "@datafn/svelte";
  import { browser } from "$app/environment";

  let {
    layout: Layout
  }: {
    layout: Component<{
      isConstrainedWidth?: boolean;
      right?: Snippet;
      children?: Snippet;
    }>;
  } = $props();

  let isRendered = $state(false);
  const loadState = createGraphLoadState();
  let isHideOrphans = $state(false);
  let graphRef = $state<GlobalGraphUsingG6>();
  let splitResource = $state<IRecordId | undefined>(undefined);
  let isConstrainedWidth = $state(false);
  const relationRowsStore = toSvelteStore<
    Array<{ links?: Record<string, any>[] }>
  >(
    datafn.node.signal({
      select: ["id", "links.#"],
      metadata: {
        includeTrashed: true,
        includeArchived: true
      }
    }),
    { initialData: [] }
  );
  const rootNodesStore = toSvelteStore(
    datafn.node.signal({
      select: ["id", "label", "body", "contentType", "parent.*"],
      filters: {
        contentType: { $in: [...rootNodeTypeList] },
        creationContext: { $is_empty: true },
        metaType: { $is_empty: true }
      }
    }),
    { initialData: [] }
  );
  const relationRows = $derived(
    $relationRowsStore.data.flatMap((record) => record.links ?? [])
  );
  const graphEdges = $derived(resolveGraphEdges(relationRows));
  const linkedNodeIds = $derived(
    Array.from(
      new Set(graphEdges.map((link: any) => [link.source, link.target]).flat())
    ) as string[]
  );
  const linkedNodesStore = $derived.by(() =>
    toSvelteStore(
      datafn.node.signal({
        select: ["id", "label", "body", "contentType", "parent.*"],
        filters: {
          id: {
            $in: linkedNodeIds.length
              ? linkedNodeIds
              : ["__datafn_empty_global_graph__"]
          }
        }
      }),
      { initialData: [] }
    )
  );
  /**
   * Built in an effect, not a $derived: each node's label is rendered by
   * mounting a component and calling flushSync, and flushing inside a derived
   * re-runs effects that read this value while it is still being computed
   * (Svelte's derived_references_self). The microtask runs the flush after
   * the current effect pass instead of inside it.
   */
  let graphNodes = $state.raw<ReturnType<typeof resolveGraphNodes>>([]);
  $effect(() => {
    const nodes = [...$linkedNodesStore.data, ...$rootNodesStore.data];
    let isCancelled = false;
    queueMicrotask(() => {
      if (!isCancelled) graphNodes = resolveGraphNodes(nodes);
    });
    return () => {
      isCancelled = true;
    };
  });
  const unfilteredData = $derived({
    nodes: graphNodes,
    edges: graphEdges
      .filter((x: any) => {
        return (
          x.source &&
          x.target &&
          graphNodes.some((y) => y.id === x.source) &&
          graphNodes.some((y) => y.id === x.target)
        );
      })
      .filter(removeDuplicatesFilter)
  });
  const data = $derived(resolveFilteredData(unfilteredData, isHideOrphans));
  const isLoading = $derived(
    $relationRowsStore.loading ||
      $rootNodesStore.loading ||
      $linkedNodesStore.loading
  );

  $effect(() => {
    data;
    setTimeout(() => {
      graphRef?.rerender();
    }, 100);
  });

  function resolveGraphEdges(links: Record<string, any>[]) {
    return links
      .filter(
        (link: any) =>
          link.from &&
          link.to &&
          link.from.toString().includes("node") &&
          link.to.toString().includes("node")
      )
      .map((link: any) => ({
        source: link.from.toString(),
        target: link.to.toString(),
        id: `${link.from}|${link.to}`
      }));
  }

  function resolveFilteredData(
    input: { nodes: any[]; edges: any[] },
    isFilterOrphans: boolean
  ) {
    if (isFilterOrphans) {
      const nodes = input.nodes.filter((node) => {
        return input.edges.some(
          (edge) => edge.source === node.id || edge.target === node.id
        );
      });
      return {
        nodes,
        edges: input.edges
      };
    }
    return input;
  }

  function resolveGraphNodes(nodes: any[]) {
    return nodes
      .map((node: any) => {
        const nodeLabel = resolveNodeLabelString(node) || "";
        return {
          id: node.id.toString(),
          label: nodeLabel,
          innerHTML: renderComponentToString(node),
          innerHTMLTest: `<div>${node.label || "Untitled"}</div>`,
          type: "circle"
        };
      })
      .filter(removeDuplicatesFilter);
  }

  function renderComponentToString(node: any) {
    if (!browser) return `<div>${node.label || "Untitled"}</div>`;
    const target = document.createElement("div");
    const component = mount(NodeTitleLabelPart, {
      target,
      props: {
        item: node
      }
    });
    flushSync();
    const html = target.innerHTML;
    void unmount(component);
    return html;
  }

  function onRender() {
    isRendered = true;
  }

  function onLoadError(error: unknown) {
    logger.error("globalGraph - onLoadError", error);
    isRendered = false;
    loadState.fail();
  }

  $effect(() => {
    if (data.nodes.length === 0) {
      isRendered = false;
      loadState.reset();
    }
  });

  function onNodeSelect(event: any) {
    const newResource = event.target.id;
    logger.log({
      at: "globalGraph - onNodeSelect",
      event,
      newResource,
      splitResource
    });
    if (!newResource) return;
    if (splitResource === newResource) {
      closeSplitResource();
      return;
    }
    splitResource = newResource;
    navigation.resourceClickHandlerForGraph(newResource, event);
  }
  function closeSplitResource() {
    if (!splitResource) return;
    navigation.closeResource({ id: splitResource });
    splitResource = undefined;
  }

  function onCanvasClick() {
    const splitMode = splitResource
      ? determineResourceAccessMode(splitResource)
      : undefined;
    navigation.closeResource({
      accessMode:
        splitMode === AccessMode.BESIDE_PAGE
          ? AccessMode.BESIDE_PAGE
          : AccessMode.BESIDE_BASE
    });
    splitResource = undefined;
  }
</script>

<Layout bind:isConstrainedWidth>
  {#snippet right()}
    <span class="flex items-center gap-3 text-fgs3 text-b3 h-full">
      {#if !isConstrainedWidth && data.nodes.length > 0}
        <span>
          {data.nodes.length} nodes
        </span>
        <span>
          {data.edges.length} connections
        </span>
        <Divider
          orientation={Orientation.Vertical}
          colorStrength={ColorStrength.Strong}
        />
      {/if}
      <SwitchInput
        label={{ label: "Hide orphans" }}
        size={Size.sm}
        bind:checked={isHideOrphans}
        onChange={() => {
          setTimeout(() => {
            graphRef?.rerender();
          }, 100);
        }}
      />
    </span>
  {/snippet}
  {#if !isRendered}
    <div
      class="absolute z-10 inset-0 w-full h-full flex justify-center items-center bg-bgs1"
    >
      {#if loadState.isFailed}
        <EmptyStatusView
          mainText="Couldn't load the graph."
          subText="Check your connection and try again."
          actionText={loadState.attempt > 0 ? "Reload" : "Retry"}
          onclick={loadState.retry}
        />
      {:else}
        <EmptyStatusView
          isLoadingState={isLoading || data.nodes.length > 0}
          mainText="Not enough data."
        />
      {/if}
    </div>
  {/if}
  {#if data.nodes.length > 0}
    {#key loadState.attempt}
      <GlobalGraphUsingG6
        bind:this={graphRef}
        {data}
        {onRender}
        {onLoadError}
        onSelect={onNodeSelect}
        {onCanvasClick}
        layout="d3-force"
      />
    {/key}
  {/if}
</Layout>
