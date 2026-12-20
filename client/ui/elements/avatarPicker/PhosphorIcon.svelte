<script lang="ts">
  import {
    loadPhosphorBody,
    loadedPhosphorBody
  } from "@21n/ui/elements/avatarPicker/phosphor-icons";
  import type { PhosphorPickerWeight } from "@21n/ui/elements/avatarPicker/phosphor-data";

  /** A Phosphor icon from the picker set, sized by the surrounding font size. */
  let {
    name,
    weight = "regular",
    class: className = ""
  }: {
    name: string;
    weight?: PhosphorPickerWeight;
    class?: string;
  } = $props();

  let loaded = $state<{ key: string; body: string | undefined }>();
  const key = $derived(`${weight}:${name}`);
  const body = $derived(
    loaded?.key === key ? loaded.body : loadedPhosphorBody(name, weight)
  );

  $effect(() => {
    const requested = key;
    if (loadedPhosphorBody(name, weight) !== undefined) return;
    let isCurrent = true;
    loadPhosphorBody(name, weight)
      .then((value) => {
        if (isCurrent) loaded = { key: requested, body: value };
      })
      .catch(() => {
        if (isCurrent) loaded = { key: requested, body: undefined };
      });
    return () => {
      isCurrent = false;
    };
  });
</script>

<svg
  class={className}
  width="1em"
  height="1em"
  viewBox="0 0 256 256"
  fill="currentColor"
  aria-hidden="true"
  data-phosphor-icon={name}
>
  {#if body}
    {@html body}
  {/if}
</svg>
