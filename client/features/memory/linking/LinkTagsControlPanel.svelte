<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import InlineErrorMessage from "@21n/ui/elements/text/InlineErrorMessage.svelte";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";
  import { toasts } from "@nucleum/shared-state/notifications/notification.store";
  import view from "@21n/ui/environment/view.store";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { cn } from "@21n/ui/environment/presentation";
  import type {
    ILinkTag,
    ILinkTagGroup
  } from "@nucleum/datafn/link.type";
  import LinkTagsGroup from "@nucleum/features/memory/linking/LinkTagsGroup.svelte";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { toSvelteStore } from "@datafn/svelte";
  import { writable } from "svelte/store";
  import { generateResourceId } from "@nucleum/datafn/id.utils";
  import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
  import { resolveHostVisibility } from "@nucleum/shell/rightPanel/right-panel-visibility";
  import { signalWhileVisible } from "@nucleum/shell/topNav/contextZone/visible-signal";

  let {
    accessPoint = null
  }: {
    accessPoint?: ResourceAccessPoint | null;
  } = $props();
  let inputValue = $state("");
  let errorMessage = $state<string | null>(null);
  let isAddFocused = $state(false);
  const linkTagQuery = {
    select: ["id", "label", "group", "updatedAt", "createdAt"]
  };
  const isCatchingUp = writable(false);
  const linkTagStore = toSvelteStore<ILinkTag[]>(
    signalWhileVisible<any>(() => datafn.linkTag.signal(linkTagQuery), {
      isVisible: resolveHostVisibility(),
      resources: [Resource.linkTag],
      isCatchingUp
    }),
    { initialData: [] }
  );
  const linkTags = $derived($linkTagStore.data);
  const isListBehind = $derived($isCatchingUp || Boolean($linkTagStore.error));
  let groupedTagsRead: Promise<ILinkTag[]> | undefined;
  let lastGroupLookup: Promise<unknown> = Promise.resolve();
  const groups = $derived.by(() =>
    resolveLinkTagGroups(linkTags).filter((group): group is ILinkTagGroup =>
      Boolean(group)
    )
  );

  function resolveLinkTagGroups(data: ILinkTag[]): ILinkTagGroup[] {
    const groupsArray = data?.reduce(
      (acc, item) => {
        const group = item.group ?? "";
        if (!acc[group]) {
          acc[group] = [];
        }
        acc[group].push(item);
        return acc;
      },
      {} as Record<string, ILinkTag[]>
    );
    const groups = Object.entries(groupsArray).map(([group, items]) => ({
      group,
      items: items.filter(activeResourceFilter)
    }));
    const withoutGroup = groups.find((item) => item.group === "");
    return [withoutGroup, ...groups.filter((item) => item.group !== "")].filter(
      (item): item is ILinkTagGroup => Boolean(item)
    );
  }

  function resolveSavedLinkTag(result: ILinkTag | ILinkTag[] | undefined) {
    return Array.isArray(result) ? result[0] : result;
  }

  /**
   * The tags to change or compare with. The list on screen may miss changes
   * until it has caught up after being covered, so they are read again then.
   */
  async function readCurrentTags() {
    if (!isListBehind) return linkTags;
    const result = await datafn.linkTag.query(linkTagQuery);
    return (result.data ?? []) as ILinkTag[];
  }

  /**
   * The tags for changes of whole groups. Those changes name the groups on
   * screen, so all of them made while the list is behind share one read: a
   * later read would no longer find tags the first change moved to another
   * group.
   */
  function readGroupedTags() {
    if (!isListBehind) return readCurrentTags();
    if (!groupedTagsRead) {
      const read = readCurrentTags();
      groupedTagsRead = read;
      read.catch(() => {
        if (groupedTagsRead === read) groupedTagsRead = undefined;
      });
    }
    return groupedTagsRead;
  }

  /** A read is shared only until the list shows something newer. */
  $effect(() => {
    void [linkTags, isListBehind, $isCatchingUp];
    groupedTagsRead = undefined;
  });

  /**
   * The tags of a group as submitted now. It resolves after the lookups
   * submitted before it, so changes of groups are saved in that order.
   */
  async function resolveGroupItems(groupName: string) {
    const read = readGroupedTags();
    const turn = Promise.allSettled([lastGroupLookup, read]);
    lastGroupLookup = turn;
    await turn;
    return (
      resolveLinkTagGroups(await read).find(
        (group) => group.group === groupName
      )?.items ?? []
    );
  }

  function resolveTagParts(label: string, group?: string) {
    let resolvedLabel = label.trim();
    let resolvedGroup = group?.trim();
    if (!resolvedGroup && resolvedLabel.includes(":")) {
      const [groupPart, ...labelParts] = resolvedLabel.split(":");
      resolvedGroup = groupPart.trim();
      resolvedLabel = labelParts.join(":").trim();
    }
    return {
      label: resolvedLabel,
      group: resolvedGroup?.toLowerCase() ?? ""
    };
  }

  async function saveLinkTag(label: string, group?: string) {
    const next = resolveTagParts(label, group);
    const existingTag = (await readCurrentTags()).find(
      (tag) =>
        tag.label?.toLowerCase() === next.label.toLowerCase() &&
        (tag.group ?? "").toLowerCase() === next.group
    );
    if (existingTag) return existingTag;
    const now = new Date();
    const record = {
      id: generateResourceId(Resource.linkTag),
      ...next,
      createdAt: now,
      updatedAt: now
    };
    await datafn.linkTag.mutate({
      operation: "insert",
      id: record.id,
      record
    });
    return record;
  }

  async function save(params?: { group: string; label: string }) {
    if (!inputValue && !params?.label) {
      errorMessage = "Tag cannot be empty";
      return;
    }
    let result;
    if (params) {
      result = await saveLinkTag(params.label, params.group);
    } else {
      result = await saveLinkTag(inputValue);
    }
    logger.log({ at: "LinkTagsControlPanel save", result });
    const savedLinkTag = resolveSavedLinkTag(result);
    if (savedLinkTag?.label) {
      toasts.success(`**${savedLinkTag.label}** added to link tags`);
    }
    inputValue = "";
  }

  function onRemove(e: CustomEvent<IRecordId>) {
    logger.log({ at: "LinkTagsControlPanel onRemove", id: e.detail });
    datafn.linkTag.mutate({
      operation: "trash",
      id: e.detail
    });
  }

  function onUpdate(e: CustomEvent<{ id: IRecordId; label: string }>) {
    logger.log({ at: "LinkTagsControlPanel onUpdate", ...e.detail });
    datafn.linkTag.mutate({
      operation: "merge",
      id: e.detail.id,
      record: {
        label: e.detail.label
      }
    });
  }

  async function onUpdategroup(e: CustomEvent<{ group: string; newgroup: string }>) {
    const { group, newgroup } = e.detail;
    const tags = (await resolveGroupItems(group)).map((item) => item.id);
    logger.log({
      at: "LinkTagsControlPanel onUpdategroup",
      group,
      newgroup,
      tags
    });
    if (tags)
      await datafn.linkTag.mutate(
        tags.map((id) => ({
          operation: "merge",
          id,
          record: { group: newgroup }
        }))
      );
  }

  async function onBulkDelete(e: CustomEvent<string>) {
    const group = e.detail;
    const tags = (await resolveGroupItems(group)).map((item) => item.id);
    logger.log({ at: "LinkTagsControlPanel onBulkDelete", group, tags });
    if (tags)
      await datafn.linkTag.mutate(
        tags.map((id) => ({
          operation: "trash",
          id
        }))
      );
    else toasts.error("No tags to delete");
  }
</script>

<div
  class={cn("flex flex-col gap-6 pt-3 w-full h-full", {
    "px-4":
      accessPoint === ResourceAccessPoint.LIBRARY ||
      accessPoint === ResourceAccessPoint.BROWSER
  })}
>
  <div class="w-full flex cw:gap-3 gap-4">
    <div
      class={cn(
        "flex-1 flex items-center px-4 h-10 border cw:rounded-md rounded-full",
        {
          "border-aps1": isAddFocused,
          "border-brs3": !isAddFocused
        }
      )}
    >
      <TextInput
        bind:value={inputValue}
        style={InputStyle.PLAIN}
        placeholder="Type relation or group:relation"
        onEnter={() => save()}
        onFocus={() => (isAddFocused = true)}
        onBlur={() => (isAddFocused = false)}
      />
    </div>
    {#if $view.isConstrainedWidth}
      <UnstyledButton
        aria-label="Add"
        class="w-14 h-full flex justify-center items-center bg-bgs2 rounded-md"
        onclick={() => save()}
      >
        <Icon icon="plus" />
      </UnstyledButton>
    {:else}
      <Button
        icon="plus"
        label="Add"
        type={ButtonVariant.PRIMARY}
        onclick={() => save()}
      />
    {/if}
  </div>
  {#if errorMessage}
    <InlineErrorMessage bind:error={errorMessage} />
  {/if}
  <div class="flex flex-col flex-grow gap-4 px-0.5 overflow-auto">
    {#if !groups || groups.length === 0 || groups.every((x) => x.items.length === 0)}
      <div class="flex flex-col gap-4 justify-center items-center flex-grow">
        <EmptyStatusView
          mainText="No relations found."
          subText="Add some relations to start using for link relationships."
        />
      </div>
    {:else}
      {#each groups as group}
        {#if group?.items && group.items.length > 0}
          <LinkTagsGroup
            {group}
            onSave={(e) => save(e.detail)}
            onUpdateGroupName={onUpdategroup}
            {onBulkDelete}
            {onRemove}
            {onUpdate}
          />
        {/if}
      {/each}
      <ScrollViewBottomSpacer />
    {/if}
  </div>
  <!-- <InlineInfoBanner
    type={InfoTextType.TIP}
    content="Tip: Use relations to maintain relationship information between nodes."
    action={{
      label: "Learn more",
      action:
        $appStore?.appData?.urls?.kbLinkTags ??
        "https://docs.memotron.io/page/faqs"
    }}
  /> -->
</div>
