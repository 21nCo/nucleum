<script lang="ts">
  import Divider from "@21n/ui/elements/Divider.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { cn } from "@21n/ui/environment/presentation";
  import { isValidArrayWithData } from "@21n/shared-utils/obj.utils";
  import { NestedListStyle, type NestedItemContent } from "@21n/ui/compositions/nestedList/nestedList.type";
  import NestedListItem from "@21n/ui/compositions/nestedList/NestedListItem.svelte";
  let {
    items = [],
    contentCallback,
    childrenCallback,
    style = NestedListStyle.DEFAULT,
    isExpandOnClickAnywhere = false,
    isShowAddTextInput = false,
    addPlaceholder = "Add new item",
    onAddAction = undefined,
    onAddSub = undefined,
    onClick = undefined,
    activeId = undefined
  }: {
    items?: string[];
    /** The item shown as active, at any nesting level. */
    activeId?: string;
    contentCallback: (id: string) => Promise<NestedItemContent>;
    childrenCallback: (id: string) => Promise<string[]>;
    style?: NestedListStyle;
    isExpandOnClickAnywhere?: boolean;
    isShowAddTextInput?: boolean;
    addPlaceholder?: string;
    onAddAction?: ((payload: { label: string }) => void) | undefined;
    onAddSub?:
      | ((payload: {
          id: string;
          label: string;
          children: string[];
        }) => void)
      | undefined;
    onClick?:
      | ((payload: {
          id: string;
          event: MouseEvent;
        }) => void)
      | undefined;
  } = $props();
  let addTextInputValue = $state("");
  let expandedItem = $state<string | undefined>(undefined);

  function handleAdd() {
    onAddAction?.({
      label: addTextInputValue
    });
    addTextInputValue = "";
  }
</script>

{#if isValidArrayWithData(items) || isShowAddTextInput}
  <div
    class={cn("flex flex-col w-full h-full", {
      "border border-brs3 rounded-md": style === NestedListStyle.OUTLINED
    })}
  >
    {#if isValidArrayWithData(items)}
      {#each items as item, index (item)}
        <NestedListItem
          id={item}
          {index}
          totalLength={items.length}
          {style}
          {contentCallback}
          {childrenCallback}
          {isExpandOnClickAnywhere}
          {isShowAddTextInput}
          {expandedItem}
          {activeId}
          isActive={activeId === item}
          {onClick}
          onAddSubAction={onAddSub}
          onExpand={(id) => {
            if (id) expandedItem = id;
          }}
        />
        {#if style === NestedListStyle.OUTLINED && index !== items.length - 1}
          <Divider />
        {/if}
      {/each}
    {/if}
    {#if isShowAddTextInput}
      <div class="flex p-3">
        <TextInput
          bind:value={addTextInputValue}
          style={InputStyle.PLAIN}
          icon="plus"
          placeholder={addPlaceholder}
          isShowSaveControl={addTextInputValue !== ""}
          onSave={handleAdd}
          onCancel={() => (addTextInputValue = "")}
          onEnter={handleAdd}
        />
      </div>
    {/if}
  </div>
{/if}
