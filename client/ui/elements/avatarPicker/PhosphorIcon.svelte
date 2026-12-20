<script lang="ts">
  import {
    loadPhosphorBody,
    loadedPhosphorBody
  } from "@21n/ui/elements/avatarPicker/phosphor-icons";
  import type { PhosphorPickerWeight } from "@21n/ui/elements/avatarPicker/phosphor-data";

  /**
   * A Phosphor icon from the picker set, sized by the surrounding font size.
   * `onavailability` reports whether the icon could be drawn, so a caller can
   * show a fallback; a failed load is retried when the browser comes online.
   */
  let {
    name,
    weight = "regular",
    class: className = "",
    onavailability = undefined
  }: {
    name: string;
    weight?: PhosphorPickerWeight;
    class?: string;
    onavailability?: ((isAvailable: boolean) => void) | undefined;
  } = $props();

  let loaded = $state<{ key: string; name: string; body: string | undefined }>();
  let attempt = $state(0);
  const key = $derived(`${weight}:${name}`);
  /**
   * While another weight of the same icon loads, the last drawn weight stays
   * in place, so switching Fill does not blank every icon for a frame. A new
   * name never shows the previous icon, since the cell would then draw one
   * icon and pick another.
   */
  const body = $derived(
    loaded?.key === key
      ? loaded.body
      : (loadedPhosphorBody(name, weight) ??
          (loaded?.name === name ? loaded.body : undefined))
  );

  $effect(() => {
    const requested = key;
    void attempt;
    const cached = loadedPhosphorBody(name, weight);
    if (cached !== undefined) {
      if (loaded?.key !== requested || loaded.body !== cached) {
        loaded = { key: requested, name, body: cached };
      }
      onavailability?.(true);
      return;
    }
    let isCurrent = true;
    let retryOnline: (() => void) | undefined;
    loadPhosphorBody(name, weight)
      .then((value) => {
        if (!isCurrent) return;
        loaded = { key: requested, name, body: value };
        onavailability?.(value !== undefined);
      })
      .catch(() => {
        if (!isCurrent) return;
        loaded = { key: requested, name, body: undefined };
        onavailability?.(false);
        retryOnline = () => attempt++;
        window.addEventListener("online", retryOnline, { once: true });
      });
    return () => {
      isCurrent = false;
      if (retryOnline) window.removeEventListener("online", retryOnline);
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
