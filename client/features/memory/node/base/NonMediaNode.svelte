<script lang="ts">
  import { getPanelHeaderHost } from "@nucleum/features/records/panel-header-host.svelte";
  import RightPanelSurface from "@nucleum/features/records/RightPanelSurface.svelte";
  import {
    ReadingWidth,
    resolveReadingWidth
  } from "@nucleum/features/memory/node/reading-width";
  import { onDestroy, untrack } from "svelte";
  import {
    isNodeContentShownNarrow,
    isNodeSidePanelOpen
  } from "@nucleum/features/memory/node/node-layout";
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import InlineMarkdownTextInput from "@nucleum/features/memory/markdown/content/InlineMarkdownTextInput.svelte";
  import NodeLoadingPulse from "@21n/ui/elements/feedback/animations/NodeLoadingPulse.svelte";
  import type { IActiveNodeStore } from "@nucleum/features/memory/node/node.store";
  import NodeRightPane from "@nucleum/features/memory/node/rightPanel/NodeRightPane.svelte";
  import NodeTitleBreadcrumbs from "@nucleum/features/memory/node/title/NodeTitleBreadcrumbs.svelte";
  import NodeContent from "@nucleum/features/memory/node/content/NodeContent.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import ResourceStatusBanner from "@nucleum/features/records/RecordStatusBanner.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { cn } from "@21n/ui/environment/presentation";
  import NodeIdentity from "@nucleum/features/memory/node/identity/NodeIdentity.svelte";
  import StarredMark from "@nucleum/features/records/identity/StarredMark.svelte";
  import { captureCopyEditOwner, createCopyEditDraft, ResourceActions } from "@nucleum/features/records/resource.actions";
  import { resolveTitleSaveQueue } from "@nucleum/features/records/title-save-queue";
  import {
    bodyTitleKey,
    observeBodyTitle
  } from "@nucleum/features/records/identity/body-title-visibility";
  import { getContextZonePane } from "@nucleum/shell/topNav/contextZone/context-zone";
  import {
    headingNodeTypes,
    NodeView
  } from "@nucleum/features/memory/node/node.type";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import { isRightPanelView } from "@nucleum/features/records/right-panel-collapse";
  import PropertiesPane from "@nucleum/features/collections/properties/PropertiesPane.svelte";
  import NodeRightPaneContent from "@nucleum/features/memory/node/rightPanel/NodeRightPaneContent.svelte";
  import NodeDefaultRightPane from "@nucleum/features/memory/node/rightPanel/NodeDefaultRightPane.svelte";
  import NodeBirdView from "@nucleum/features/memory/node/birdView/NodeBirdView.svelte";
  import {
    AccessMode,
    ResourceAccessPoint
  } from "@nucleum/datafn/resource.type";
  import FullScreenCloseButton from "@nucleum/shell/navigation/components/FullScreenCloseButton.svelte";
  import { getMdStore } from "@nucleum/features/memory/markdown/markdown.store";
  import TableOfContents from "@nucleum/features/memory/markdown/TableOfContents.svelte";
  import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";

  import CoverPicker from "@nucleum/features/records/cover/CoverPicker.svelte";
  import CoverRenderer from "@nucleum/features/records/cover/CoverRenderer.svelte";
  import { hoverable } from "@21n/ui/actions/hover.action";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";

  let {
    node,
    selectedView = NodeView.CONTENT,
    isConstrainedWidth = false,
    isOverviewPanelShown = false,
    isTocInline = false,
    isShowFloatingBar = $bindable(true)
  }: {
    node: IActiveNodeStore;
    selectedView?: NodeView;
    isConstrainedWidth?: boolean;
    /**
     * Shows the right panel beside the content: the overview (pinned
     * properties, the side note and details) or another view such as Links.
     * The table of contents then moves to the left gutter.
     */
    isOverviewPanelShown?: boolean;
    /** With the right panel, lists the contents in full on the left. */
    isTocInline?: boolean;
    isShowFloatingBar?: boolean;
  } = $props();

  const panelHeaderHost = getPanelHeaderHost();
  /** The view switcher on top of the right panel. */
  const panelHeader = $derived(panelHeaderHost?.header);
  /** Pane this view of the note is open in; its top bar reads the body title. */
  const bodyTitlePane = getContextZonePane();
  let lastScrollTop = 0;
  let mdId = generateSimpleRandomId();
  let refreshId: number = new Date().getTime();
  let isCoverPickerHovered = false;
  let mdStore = $derived(getMdStore(mdId));
  let cover = $derived($node.cover);
  const readingWidth = $derived(resolveReadingWidth($node.config));
  const isWidened = $derived(readingWidth === ReadingWidth.Full);

  let isReadOnlyMode = $derived(
    $node.isInReadOnlyMode ||
      $node.isLocked ||
      $node.isArchived ||
      $node.trashedAt != null
  );

  function onScroll(e: any) {
    const st = e.target?.scrollTop;
    if (st === 0 || st < 50) {
      isShowFloatingBar = true;
    } else if (st > lastScrollTop) {
      isShowFloatingBar = false;
    } else if (st < lastScrollTop) {
      isShowFloatingBar = true;
    }
    lastScrollTop = st;

    const headingElements = document.querySelectorAll("[data-type*='HEADING']");
    const visibleHeadings = Array.from(headingElements).filter((element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.top >= 0 &&
        rect.left >= 0 &&
        rect.bottom <=
          (window.innerHeight || document.documentElement.clientHeight) &&
        rect.right <=
          (window.innerWidth || document.documentElement.clientWidth)
      );
    });
    $mdStore.headingsInView = visibleHeadings.map((x) => x.id);
  }
  /**
   * The inline title editor reads its value once, so it is remounted when a
   * rename from the top bar title finishes (the node leaves edit mode).
   */
  let titleRevision = $state(0);
  let wasRenaming = false;
  let isBodyTitleCurrent: (() => boolean) | undefined;
  $effect(() => {
    const isRenaming = !!$node.isInEditMode;
    if (wasRenaming && !isRenaming && !isBodyTitleCurrent?.()) {
      untrack(() => titleRevision++);
    }
    wasRenaming = isRenaming;
  });

  async function unstar() {
    await new ResourceActions($node, {
      accessPoint: ResourceAccessPoint.SELF
    })
      .star()
      .callback?.();
  }

  let lastBodySave: { id: string; sequence: number } | undefined;
  const titleDraft = createCopyEditDraft(() => node.id, async ({ label, assertOwner }: {
    label: string;
    assertOwner: () => void;
  }) => {
    const originalNode = node;
    const id = node.id.toString();
    const result = resolveTitleSaveQueue(id).submit(label, (next) => {
      assertOwner();
      return originalNode.modify({ label: next });
    });
    lastBodySave = { id, sequence: result.sequence };
    await result.save;
  }, 1000);
  onDestroy(titleDraft.dispose);

  function changeBodyTitle(label: string) {
    const id = node.id.toString();
    const queue = resolveTitleSaveQueue(id);
    const sequence = queue.latestSequence;
    const isCurrent = () => node.id.toString() === id && (
      queue.isLatest(sequence) || (lastBodySave?.id === id && queue.isLatest(lastBodySave.sequence))
    );
    isBodyTitleCurrent = isCurrent;
    titleDraft.schedule({
      label: label.trim(),
      assertOwner: captureCopyEditOwner(() => node.id)
    }, () => !isCurrent());
  }

  async function onViewSwitch(e: CustomEvent<NodeView>) {
    selectedView = e.detail;
    navigation.toggleSearchParamRecordSpecific($node.id, {
      [AppSearchParam.NODE_VIEW]: selectedView
    });
    if (selectedView === NodeView.CONTENT) {
      await node.init({
        accessMode: $node.accessMode,
        accessPoint: ResourceAccessPoint.SELF
      });
      refreshId = new Date().getTime();
      await node.afterInit();
    }
  }

  async function handleCoverPhotoChange(e: CustomEvent) {
    await node.modify({
      cover: e.detail
    });
  }

  async function closeCoverPicker() {
    node.toggleCoverPicker(false);
  }

  async function removeCoverPhoto(e: MouseEvent) {
    e.stopPropagation();
    await node.modify({
      cover: ""
    });
    node.toggleCoverPicker(false);
  }
</script>

<div
  class="relative w-full h-full flex flex-col bg-bgs1 rounded-md"
  id="mdcontainer-{mdId}"
>
  {#if $node}
    {#if selectedView === NodeView.CONTENT}
      {@const isRenderCover =
        $node.contentType === NodeType.NODULAR_MARKDOWN &&
        cover &&
        !$node.focusedBlock}
      {#key refreshId}
        <div
          class={cn("h-full w-full flex mo:gap-0 cw:gap-0 gap-4", {
            "otop:pt-12": !isRenderCover,
            "px-4": !isRenderCover && !isOverviewPanelShown,
            "pl-4": !isRenderCover && isOverviewPanelShown,
            "justify-center": !isWidened,
            "dp:grid dp:grid-cols-[1fr_auto_1fr] dp:gap-2":
              !isWidened && !isConstrainedWidth && !isOverviewPanelShown,
            "dp:grid dp:grid-cols-[3rem_minmax(0,1fr)_auto] dp:gap-4":
              !isWidened &&
              !isConstrainedWidth &&
              isOverviewPanelShown &&
              !isTocInline,
            "dp:grid dp:grid-cols-[16rem_minmax(0,1fr)_auto] dp:gap-4":
              !isWidened &&
              !isConstrainedWidth &&
              isOverviewPanelShown &&
              isTocInline,
            "px-0":
              isConstrainedWidth && $node.panel !== ResourcePanelType.DEFAULT
          })}
        >
          {#if !isConstrainedWidth || isNodeContentShownNarrow($node.panel)}
            {#if isOverviewPanelShown}
              <div class="flex min-w-0">
                <TableOfContents
                  {mdId}
                  isHideEmptyPlaceholder={true}
                  isExpandOnHover={!isTocInline}
                  side="left"
                />
              </div>
            {:else}
              <div class="min-w-0" />
            {/if}
            <div
              class={cn("flex flex-col justify-center items-center h-full", {
                "flex-grow": isWidened,
                "flex-grow overflow-auto": !isWidened,
                "max-w-160": readingWidth === ReadingWidth.Narrow,
                "max-w-200": readingWidth === ReadingWidth.Wide,
                "dp:min-w-160":
                  readingWidth === ReadingWidth.Narrow &&
                  !isConstrainedWidth &&
                  !isOverviewPanelShown,
                "dp:min-w-200":
                  readingWidth === ReadingWidth.Wide &&
                  !isConstrainedWidth &&
                  !isOverviewPanelShown,
                "min-w-xl w-full justify-self-center":
                  isOverviewPanelShown && !isWidened
              })}
            >
              {#if isRenderCover}
                <div
                  class="relative flex w-full cw:h-32 h-72 justify-center items-center"
                  use:hoverable={{
                    onHover: (e) => {
                      isCoverPickerHovered = e;
                    }
                  }}
                >
                  <CoverRenderer {cover} class="w-full h-full object-cover" />
                  {#if isCoverPickerHovered && !isReadOnlyMode}
                    <div
                      class="absolute top-0 left-0 w-full h-full flex gap-4 items-center justify-center bg-bgs2/70"
                    >
                      <Button
                        label="Replace"
                        icon="reset"
                        size={Size.sm}
                        onclick={() => {
                          node.toggleCoverPicker(true);
                        }}
                      />
                      <Button
                        label="Remove"
                        icon="trash"
                        type={ButtonVariant.DANGER}
                        size={Size.sm}
                        onclick={removeCoverPhoto}
                      />
                    </div>
                  {/if}
                </div>
              {/if}
              {#if headingNodeTypes.includes($node.contentType)}
                {#key $node.mdParent?.map((x) => x.toString())?.join(".")}
                  <header class="flex w-full px-12 py-4">
                    <NodeTitleBreadcrumbs
                      id={$node.id}
                      mdParent={$node.mdParent}
                      currentLabel={$node.label}
                      onClick={(event) => {
                        node.eventStore.set({
                          event: event.detail.event,
                          id: event.detail.item.resourceId
                        });
                      }}
                    />
                  </header>
                {/key}
              {/if}
              {#if $node.contentType === NodeType.NODULAR_MARKDOWN && $node.isShowCoverPicker}
                <div class="h-full w-full overflow-auto">
                  <CoverPicker
                    value={cover}
                    onClose={closeCoverPicker}
                    onChange={handleCoverPhotoChange}
                    onSelect={handleCoverPhotoChange}
                  />
                </div>
              {:else}
                <main
                  class={cn(
                    "relative flex flex-col gap-6 mo:pr-0 h-full w-full overflow-auto",
                    {
                      "cw:px-4": isRenderCover
                    }
                  )}
                  onscroll={onScroll}
                >
                  {#if !$node.focusedBlock}
                    <div class="min-h-20" />
                    <div
                      use:observeBodyTitle={bodyTitleKey(
                        bodyTitlePane.id,
                        $node.id.toString()
                      )}
                    >
                      <span class="flex mo:ml-0 cw:ml-0 ml-11 mb-1">
                        <NodeIdentity
                          {node}
                          isReadOnly={isReadOnlyMode}
                          size="lg"
                        />
                      </span>
                      <span
                        class="node-title flex gap-3 font-medium text-start mo:ml-0 cw:ml-0 ml-12 py-3 userdata text-h2"
                      >
                        {#if !isReadOnlyMode}
                          {#key titleRevision}
                            <TextInput
                              id={`title-${$node.id}`}
                              size={Size.xl}
                              bind:value={$node.label}
                              inlineEditor={InlineMarkdownTextInput}
                              style={InputStyle.PLAIN}
                              placeholder="Node title"
                              width="w-full"
                              onChange={(e) => changeBodyTitle(e.detail ?? "")}
                              onKeydown={(e) => {
                                const event = e.detail;
                                if (event.key === "ArrowDown") {
                                  event.preventDefault();
                                  if ($mdStore.blocks[0].id)
                                    mdStore.focus.set({
                                      id: $mdStore.blocks[0].id
                                    });
                                }
                              }}
                            />
                          {/key}
                        {:else}
                          {$node.label || $node.body || ""}
                        {/if}
                        <span class="flex items-center self-center">
                          <StarredMark
                            isStarred={!!$node.isStarred}
                            onUnstar={unstar}
                          />
                        </span>
                      </span>
                    </div>
                  {/if}
                  <div class="cw:px-0 px-12">
                    <ResourceStatusBanner resource={node} />
                  </div>
                  {#if $node.types && $node.types.length > 0 && !$node.focusedBlock && !isOverviewPanelShown}
                    <!-- TODO - later - show properties of focused node if the focused blocks is associated with a type collection -->
                    <PropertiesPane
                      item={node}
                      resource={Resource.node}
                      isVisibleProps={true}
                      onShowAll={() => {
                        node.switchPanel(ResourcePanelType.PROPERTIES);
                      }}
                    />
                  {/if}
                  <NodeContent {node} {mdId} {isReadOnlyMode} />
                </main>
              {/if}
            </div>
          {:else if isConstrainedWidth && $node.panel === ResourcePanelType.INFO}
            <div class="flex w-full h-full overflow-y-auto">
              <NodeDefaultRightPane {node} />
            </div>
          {:else if isConstrainedWidth && $node.panel !== ResourcePanelType.CONTENT}
            <NodeRightPaneContent {node} {mdId} />
          {/if}

          {#if isOverviewPanelShown}
            <RightPanelSurface
              class="flex flex-col h-full shrink-0"
              currentClass="border-l border-l-brs2"
              testId="node-right-panel"
              header={panelHeader}
            >
              <div class="flex flex-1 min-h-0 *:border-l-0">
                {#if isRightPanelView($node.panel)}
                  <NodeRightPane {node} {mdId} isHeadingShown={!panelHeader} />
                {:else}
                  <aside class="flex shrink-0 w-md h-full overflow-y-auto">
                    <NodeDefaultRightPane {node} isBesideContent={true} />
                  </aside>
                {/if}
              </div>
            </RightPanelSurface>
          {:else if !isConstrainedWidth || !isNodeSidePanelOpen($node.panel, $node.isInFocusMode)}
            <div class="flex max-w-sm px-1">
              <TableOfContents
                {mdId}
                isHideEmptyPlaceholder={true}
                isExpandOnHover={isConstrainedWidth}
              />
            </div>
          {/if}
        </div>
      {/key}
    {:else}
      <NodeBirdView {node} />
    {/if}
  {:else}
    <div class="w-full h-full pt-4 px-20 otop:pt-12">
      <NodeLoadingPulse />
    </div>
  {/if}
  {#if ($node.accessMode === AccessMode.BESIDE_BASE || $node.accessMode === AccessMode.BESIDE_PAGE) && (!$node.panel || $node.panel === ResourcePanelType.NONE)}
    <FullScreenCloseButton accessMode={$node.accessMode} isFloat={true} />
  {/if}
</div>
