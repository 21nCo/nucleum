<script lang="ts">
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { onDestroy, onMount } from "svelte";
  import { requireRecordRenderer } from "@nucleum/shared-state/resources/record-renderer";
  const Records = requireRecordRenderer();
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { Arrangement } from "@21n/ui/elements/direction.enum";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { activeResourceFilter } from "@nucleum/datafn/resource-filters";

  let {
    onSelect = undefined
  }: {
    onSelect?: ((event: CustomEvent<any>) => void) | undefined;
  } = $props();

  let isLoading = $state(true);
  let searchQuery = $state("");
  let imageNodes = $state.raw<any[]>([]);
  let lateResultsController: AbortController | undefined;
  onMount(refresh);
  onDestroy(() => lateResultsController?.abort());

  /** Shows the images of the latest request, unless the input changed since. */
  async function refresh() {
    lateResultsController?.abort();
    const controller = new AbortController();
    lateResultsController = controller;
    isLoading = true;
    const nodes = await queryImageNodes(() => {
      if (!controller.signal.aborted) imageNodes = resolveRecentImages();
    }, controller.signal);
    if (controller.signal.aborted) return;
    imageNodes = nodes;
    isLoading = false;
  }

  /** Shows the loading state until the images for the new input arrive. */
  function onInput() {
    lateResultsController?.abort();
    isLoading = true;
  }

  function resolveRecentImages() {
    return recentsStore
      .resolve({ type: Resource.node })
      .filter((node) => node.contentType === NodeType.IMAGE);
  }

  async function queryImageNodes(onLateRecents: () => void, signal: AbortSignal) {
    try {
      if (searchQuery) {
        const result = await datafn.search({
          query: searchQuery,
          resources: [Resource.node],
          fields: ["label", "text"],
          filters: {
            [Resource.node]: {
              contentType: NodeType.IMAGE
            }
          },
          source: "auto",
          prefix: true,
          fuzzy: 0.2
        });
        return ((result as { results?: { data: unknown }[] }).results ?? [])
          .map((entry: any) => entry.data)
          .filter(activeResourceFilter);
      } else {
        await recentsStore.ensureLoaded(onLateRecents, signal);
        return resolveRecentImages();
      }
    } catch (error) {
      console.error("Error fetching images from library:", error);
      return [];
    }
  }
</script>

<div class="flex flex-col gap-4 h-full">
  <div class="flex items-center gap-2">
    <TextInput
      bind:value={searchQuery}
      style={InputStyle.BORDERED}
      size={Size.sm}
      placeholder="Search Image nodes from library..."
      {onInput}
      onDebouncedChange={refresh}
    />
    {#if isLoading}
      <Icon icon="svg-spinners:90-ring-with-bg" class="stroke-fgs1" />
    {/if}
  </div>
  {#if !isLoading && imageNodes.length > 0}
    <div class="flex overflow-auto">
      <Records
        resource={Resource.node}
        accessPoint={ResourceAccessPoint.PICKER}
        arrangement={Arrangement.GRID}
        data={imageNodes}
        isPreventDefault={true}
        onClick={onSelect}
      />
    </div>
  {:else if !isLoading}
    <div class="flex flex-1 w-full items-center justify-center">
      <EmptyStatusView subText="No images found from library" />
    </div>
  {/if}
</div>
