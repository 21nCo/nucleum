<!-- TODO - slider not supported on touch devices -->
<script lang="ts">
  let {
    value = $bindable(0),
    min = 0,
    max = 6,
    step = 1,
    onInput = undefined,
    onChange = undefined,
    ariaLabel = undefined,
    ariaValueText = undefined
  }: {
    value?: number;
    min?: number;
    max?: number;
    step?: number;
    onInput?: ((event: Event) => void) | undefined;
    onChange?: ((event: Event) => void) | undefined;
    /** Accessible name of the slider when no label element names it. */
    ariaLabel?: string | undefined;
    /** Spoken value, such as "Larger +1", in place of the raw number. */
    ariaValueText?: string | undefined;
  } = $props();
</script>

<div class="flex items-center justify-center p-2">
  <input
    type="range"
    {min}
    {max}
    {step}
    aria-label={ariaLabel}
    aria-valuetext={ariaValueText}
    bind:value
    onclick={(event) => {
      event.stopPropagation();
    }}
    oninput={onInput}
    onchange={onChange}
    class="appearance-none w-full h-1 rounded-sm bg-aps2 text-aps1 focus:outline-hidden"
  />
</div>

<style>
  input[type="range"]::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 15px;
    height: 15px;
    background: rgba(var(--colors-aps1));
    border-radius: 50%;
    cursor: pointer;
  }
</style>
