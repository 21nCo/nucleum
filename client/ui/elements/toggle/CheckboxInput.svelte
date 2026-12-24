<script lang="ts">
  import FormControlLabel from "@21n/ui/elements/text/formLabel/FormControlLabel.svelte";
  let {
    label,
    checked = $bindable(false),
    width = "max-w-md"
  }: {
    label: string;
    checked?: boolean;
    width?: string;
  } = $props();
  const inputId = $props.id();
</script>

<div class="flex w-full gap-2 items-center {width}">
  <input id={inputId} type="checkbox" bind:checked />
  <FormControlLabel props={{ label }} forId={inputId} />
</div>
