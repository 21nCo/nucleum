<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { fly, type FlyParams } from "svelte/transition";
  import { viewportOverlayClass } from "./overlay-classes";

  /** Switches between an inline surface and a viewport sheet on the same element. */
  let {
    children,
    class: className,
    isSheet,
    hidden,
    intro,
    outro,
    ...attributes
  }: HTMLAttributes<HTMLDivElement> & {
    isSheet: boolean;
    intro: FlyParams;
    outro: FlyParams;
  } = $props();
</script>

<div
  {...attributes}
  class={[isSheet && viewportOverlayClass, className]}
  {hidden}
  style:display={hidden === true ? "none" : undefined}
  in:fly={intro}
  out:fly={outro}
>
  {@render children?.()}
</div>
