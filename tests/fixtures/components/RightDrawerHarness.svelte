<script lang="ts">
  import type { Component, Snippet } from "svelte";
  import type { Placement } from "@21n/ui/elements/direction.enum";
  let {
    drawer: Drawer,
    alignment,
    onInnerKey
  }: {
    drawer: Component<{
      id: string;
      title: string;
      alignment: Placement;
      children: Snippet;
    }>;
    alignment: Placement;
    onInnerKey?: (event: KeyboardEvent) => void;
  } = $props();
</script>

<Drawer id="appearance-settings" title="Appearance" {alignment}>
  <button type="button" data-testid="inner" onkeydown={onInnerKey}>
    Inner
  </button>
</Drawer>
