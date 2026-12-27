<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { hexToRGBA } from "@nucleum/features/memory/pdfAnnotator/pdfAnnotator.utils";

  let {
    annots = [],
    handleAnnotDelete,
    onTraceClicked = undefined
  }: {
    annots?: any;
    handleAnnotDelete: (e: any, id: string) => void;
    onTraceClicked?: ((detail: { id: string; pageNumber: number }) => void) | undefined;
  } = $props();
</script>

<div
  class="absolute h-full w-3/12 bg-bgs1 right-0 overflow-x-hidden overflow-y-hidden pb-2 text-fgs2"
>
  <div class="w-full h-8 p-2 bg-bgs2 z-10"><Button label="Notes" /></div>
  <div class="px-2 h-full mt-8 overflow-y-scroll">
    {#each annots as trace, index}
      <div class="relative w-full my-2 border border-red">
        <UnstyledButton
          type="button"
          class="block w-full text-left"
          onclick={() => {
            onTraceClicked?.({
              id: trace.id,
              pageNumber: trace.pageNumber
            });
          }}
        >
          {#if trace.comment}
            <div
              class="w-full min-h-fit p-2 bg-bgs2 rounded-md text-sm text-fgs2"
            >
              {#if trace.selectedText}
                <blockquote
                  class="border-l-2 border-orange-400 p-2 opacity-50 text-xs"
                >
                  {trace.selectedText.slice(0, 100)}
                </blockquote>{/if}
              {trace.comment}
            </div>
          {:else}
            <div
              class="w-full min-h-fit p-2 bg-bgs2 rounded-md text-xs text-fgs2"
              style="text-decoration: 2px {trace.annotType?.toLowerCase()} {trace.color}; "
            >
              <span
                style={trace.annotType === "HIGHLIGHT"
                  ? `background-color: ${hexToRGBA(trace.color, 0.2)};`
                  : ""}
              >
                {trace.selectedText.slice(0, 100)}</span
              >
            </div>
          {/if}
        </UnstyledButton>
        <span class="absolute top-1 right-0 z-40">
          <Button
            icon="trash"
            size={Size.xs}
            tooltip="Delete note"
            onclick={() => handleAnnotDelete(null, trace.id)}
          />
        </span>
      </div>
    {/each}
    <p class="w-full min-h-fit p-2 my-2 text-center text-xs text-fgs2">
      End of Traces
    </p>
  </div>
</div>
