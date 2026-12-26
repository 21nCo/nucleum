<script lang="ts">
  import type { Snippet } from "svelte";
  import type { MouseEventHandler } from "svelte/elements";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import FormControlLabel from "@21n/ui/elements/text/formLabel/FormControlLabel.svelte";
  let {
    label,
    checked = $bindable(false),
    width = "max-w-md",
    testId = undefined,
    onclick = undefined,
    children = undefined
  }: {
    label: string;
    checked?: boolean;
    width?: string;
    testId?: string | undefined;
    /** Runs after `checked` has changed. */
    onclick?: MouseEventHandler<HTMLButtonElement> | undefined;
    /**
     * Draws the box itself, in place of the native box and the visible label.
     * `label` then names the checkbox for assistive technology.
     */
    children?: Snippet | undefined;
  } = $props();
  const inputId = $props.id();
</script>

{#if children}
  <UnstyledButton
    type="button"
    role="checkbox"
    aria-checked={Boolean(checked)}
    aria-label={label}
    data-testid={testId}
    onclick={(event) => {
      checked = !checked;
      onclick?.(event);
    }}
  >
    {@render children()}
  </UnstyledButton>
{:else}
  <div class="flex w-full gap-2 items-center {width}">
    <input id={inputId} type="checkbox" data-testid={testId} bind:checked />
    <FormControlLabel props={{ label }} forId={inputId} />
  </div>
{/if}
