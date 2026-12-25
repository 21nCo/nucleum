<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Popover from "@21n/ui/elements/popover/Popover.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  let {
    variant = "default",
    onAdd = undefined
  }: {
    variant?: "minimal" | "default" | "strong";
    onAdd?: ((event: CustomEvent<string>) => void) | undefined;
  } = $props();
  let popoverRef = $state<any>();
  const options = [
    {
      label: "Add existing",
      icon: "arrow-arc-left",
      value: "addExisting"
    },
    {
      label: "Create new",
      icon: "plus",
      value: "createNew"
    }
    // {
    //   label: "Create multiple",
    //   icon: "rows-plus-bottom",
    //   value: "createMultiple",
    //   isDisabled: true,
    //   badge: "soon"
    // }
  ];
</script>

<Popover bind:this={popoverRef}>
  {#if variant === "minimal"}
    <UnstyledButton
      class="flex rounded-full p-2 hover:bg-aps2 hover:border-aps1 bg-aps3 text-aps1 border border-aps2"
    >
      <Icon icon="plus" size={Size.sm} class="stroke-aps1" />
    </UnstyledButton>
  {:else}
    <Button
      icon="plus"
      label="Add"
      size={Size.sm}
      type={ButtonVariant.PRIMARY}
      style={variant === "default" ? ButtonStyle.OUTLINED : ButtonStyle.DEFAULT}
      isPreventMinWidth={true}
    />
  {/if}

  {#snippet popover()}
    <div class="flex flex-col px-2 py-2 w-48">
      {#each options as option}
        <UnstyledButton
          class="flex items-center gap-2 px-3 py-2 hover:bg-bgs2 rounded-md text-fgs2"
          onclick={() => {
            const event = new CustomEvent<string>("add", {
              detail: option.value
            });
            onAdd?.(event);
            popoverRef?.hide();
          }}
        >
          <Icon icon={option.icon} size={Size.sm} />
          <span class="text-b2"> {option.label}</span>
        </UnstyledButton>
      {/each}
    </div>
  {/snippet}
</Popover>
