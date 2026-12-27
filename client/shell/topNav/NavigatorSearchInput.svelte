<svelte:options runes={true} />

<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { get } from "svelte/store";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import TextSearchInput from "@21n/ui/compositions/search/TextSearchInput.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { navigatorSearch } from "@nucleum/shell/navigator/navigator-search";
  import { navigatorFocusRequests } from "@nucleum/shell/navigator/navigator-focus";
  import { resolveNavigatorLayer } from "@nucleum/shell/navigator/navigator-layer";

  const query = navigatorSearch.query;
  let inputRef = $state<TextSearchInput | undefined>(undefined);
  const initialFocusRequests = get(navigatorFocusRequests);

  onMount(() => {
    const release = navigatorSearch.hostInline();
    inputRef?.focus();
    return release;
  });

  $effect(() => {
    if ($navigatorFocusRequests === initialFocusRequests) return;
    untrack(() => inputRef?.focus());
  });
</script>

<div
  class="flex items-center w-full h-full gap-2 pl-3 pr-2 text-b3 focus-within:shadow-[inset_0_-2px_0_0_rgb(var(--colors-aps1))] app-framed:h-10 app-framed:pr-1 app-framed:bg-bgs3 app-framed:rounded-[var(--app-control-radius)] app-framed:focus-within:shadow-none"
>
  <Icon icon="search" size={Size.sm} class="shrink-0 stroke-fgs3" />
  <div class="flex-1 min-w-0 h-full">
    <TextSearchInput
      bind:this={inputRef}
      bind:value={$query}
      isFieldOnly={true}
      placeholder="Search or jump to..."
      ariaLabel="Search the navigator"
      testId="navigator-search-input"
      onKeydown={(event) => {
        if (navigatorSearch.keydown(event)) event.stopPropagation();
      }}
    />
  </div>
  <div class="shrink-0" use:tooltip={{ text: "Close (Esc)" }}>
    <Button
      style={ButtonStyle.PLAIN}
      size={Size.xs}
      isSquare={true}
      isRound={true}
      ariaLabel="Close navigator"
      testId="navigator-inline-close"
      class="hover:bg-bgs3 app-framed:h-8 app-framed:w-8 app-framed:rounded-[var(--app-control-radius)] app-framed:bg-bgs1 app-framed:hover:bg-bgs2"
      onclick={() =>
        navigation.toggleSearchParam([
          resolveNavigatorLayer(new URL(window.location.href)) ??
            AccessMode.PANEL
        ])}
    >
      <Icon icon="cross" size={Size.xs} />
    </Button>
  </div>
</div>
