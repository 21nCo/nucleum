<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { InputStyle, type InputLabel } from "@21n/ui/elements/input/input.type";
  import { cn } from "@21n/ui/environment/presentation";
  import InputBaseElement from "@21n/ui/elements/InputBaseElement.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  let {
    avatar = "star",
    count = $bindable(5),
    value = $bindable(0),
    style = InputStyle.BORDERED,
    label = undefined,
    isReadOnlyMode = false,
    isShowUnassigned = true,
    parentBgIndex = 1,
    onChange = undefined
  }: {
    avatar?: string;
    count?: number;
    value?: number | null;
    style?: InputStyle;
    label?: InputLabel | undefined;
    isReadOnlyMode?: boolean;
    isShowUnassigned?: boolean;
    parentBgIndex?: number;
    onChange?: ((event: CustomEvent<number>) => void) | undefined;
  } = $props();
  const resolvedAvatar = $derived(typeof avatar === "string" ? avatar : "star");
  const ratingLabel = $derived(value === null ? "Unassigned" : `${value} out of ${count}`);

  function emitChange(nextValue: number) {
    onChange?.(
      new CustomEvent("change", {
        detail: nextValue
      })
    );
  }
</script>

{#if isReadOnlyMode}
  {#if count <= 6}
    <div class={cn("flex gap-1")} role="img" aria-label={ratingLabel}>
      {#each Array(count) as _, item}
        {@const _icon = +item + 1 <= (value ?? 0) ? resolvedAvatar + "-fill" : resolvedAvatar}
        <Icon icon={`ph:${_icon}`} />
      {/each}
    </div>
  {:else}
    <span class="flex items-center gap-1">
      <Icon icon={`ph:${resolvedAvatar}-fill`} />
      <span>{value} / {count}</span>
    </span>
  {/if}
{:else}
  <InputBaseElement {style} {label} {parentBgIndex}>
    {#if typeof count === "number" && count <= 6}
      <div class={cn("flex gap-2")} role="group" aria-label={`${label?.label ?? "Rating"}: ${ratingLabel}`}>
        {#each Array(count) as _, item}
          {@const score = item + 1}
          {@const _icon = score <= (value ?? 0) ? resolvedAvatar + "-fill" : resolvedAvatar}
          <UnstyledButton
            onclick={() => {
              value = score;
              emitChange(value);
            }}
            aria-label={`${score} out of ${count}`}
            aria-pressed={score === value}
            class="flex items-center h-full"
          >
            <Icon icon={`ph:${_icon}`} />
          </UnstyledButton>
        {/each}
        {#if value === null && isShowUnassigned}
          <span class="self-center text-xs" aria-hidden="true">N/A</span>
        {/if}
      </div>
    {:else}
      <div class="flex items-center justify-between gap-1 w-full">
        <div class="flex items-center gap-1">
          <Icon icon={`ph:${resolvedAvatar}-fill`} />
          <TextInput
            {value}
            type="number"
            onChange={(e) => {
              if (e.detail) value = e.detail;
            }}
            onDebouncedChange={() => {
              if (value !== null) emitChange(value);
            }}
            style={InputStyle.PLAIN}
            numberInputParams={{ min: 1, max: count, step: 1 }}
          />
        </div>
        <span>/{count}</span>
      </div>
    {/if}
  </InputBaseElement>
{/if}
