<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import Text from "@21n/ui/elements/text/Text.svelte";
  import {
    headingNodeTypes,
    type INodeStructure
  } from "@nucleum/features/memory/node/node.type";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import {
    hierarchyFactorLimit,
    loadNoteBlocks,
    type IActiveNodeStore
  } from "@nucleum/features/memory/node/node.store";

  import {
    deepCopy,
    isValidArrayWithData,
    shallowDiff
  } from "@21n/shared-utils/obj.utils";
  import {
    flushHeldSaves,
    hasRefusedEdits,
    heldSavesState,
    isSavingNotesDirectly,
    waitForHeldEdits
  } from "@nucleum/features/memory/node/held-note-saves";
  import { ignoreReportedSaveError } from "@nucleum/features/records/reported-save-error";
  import NodularMarkdown from "@nucleum/features/memory/markdown/NodularMarkdown.svelte";
  import {
    getNotePaneEditor,
    reportNoteContentState,
    resolveNoteContentState,
    resolveUnmountedNoteContentState
  } from "@nucleum/features/memory/markdown/note-editor-focus";
  import { getContextZonePane } from "@nucleum/shell/topNav/contextZone/context-zone";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";
  import { formatDatetime } from "@21n/shared-utils/datetime/date-formatting";
  import { onDestroy, onMount, untrack } from "svelte";

  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import { logger } from "@nucleum/client/runtime/logging/logger";
  import { setContext, getContext } from "svelte";
  import { BlockAction } from "@nucleum/features/memory/markdown/md.type";
  import { wordCounter } from "@nucleum/features/memory/node/content/word-counter.action";
  import { generateResourceId } from "@nucleum/datafn/id.utils";
  import {
    hasEveryStoredBlock,
    readStoredNoteBlocks,
    resolveNoteContentStart
  } from "@nucleum/features/memory/node/content/first-block";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { IRecordId } from "@nucleum/schema/legacy/data.type";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import view from "@21n/ui/environment/view.store";
  import {
    generateMarkdownText,
    resolveHeadingParent
  } from "@nucleum/features/memory/node/node.utils";
  import {
    determineResourceAccessMode,
    resourceInList
  } from "@nucleum/datafn/resource.utils";
  import { tabs } from "@nucleum/shell/topNav/tabs/tabs.store";
  import { Context } from "@nucleum/shared-state/app-context/app-store.type";

  type BlockCreateInput = {
    id: IRecordId;
    contentType: NodeType;
    body: any;
    label?: string;
    mdParent?: IRecordId[];
  };

  let {
    node,
    mdId,
    isReadOnlyMode = false
  }: {
    node: IActiveNodeStore;
    mdId: string;
    isReadOnlyMode?: boolean;
  } = $props();
  let previousRootStructure: string[] = [];
  let pendingInsertion: BlockCreateInput[] | undefined;
  let refreshId = $state<number | undefined>(undefined);
  let markdownRef = $state<any>(undefined);
  let isInitialContentReady = $state(false);
  /**
   * Whether the note opened without some blocks of its order (see
   * {@link prepareOrderedNoteContent}): it is then shown read-only and its
   * handlers (content, structure, block actions, mentions) write nothing, so
   * no edit can save an order without them.
   */
  let isOpenedIncomplete = $state(false);
  /** Whether preparing the note's blocks gave up, so no editor is shown. */
  let isPreparationAbandoned = $state(false);
  const paneEditor = getNotePaneEditor();
  const contentPane = getContextZonePane();
  const contentState = $derived(
    resolveNoteContentState({
      isInitialContentReady,
      isOpenedIncomplete,
      isPreparationAbandoned
    })
  );
  /**
   * Tells this content's pane whether it shows an editor that takes edits,
   * so the pane's menu offers Edit only then, and holds a focus request for
   * that editor while the blocks are still being prepared.
   */
  $effect(() => {
    const state = contentState;
    paneEditor?.setContentState(state);
    reportNoteContentState(node.get().id, contentPane.id, state);
  });

  const calendarContentContext = getContext<any>(Context.CALENDAR_CONTENT);

  function propagateSavingFeedback(event: string, data: any = {}) {
    if (calendarContentContext?.publish) {
      calendarContentContext.publish(event, data);
    }
  }

  let latestSave = 0;
  let isSavePending = $state(false);

  const contentIds = $derived([
    String($node.id),
    ...($node.md?.blocks ?? []).map((block) => String(block.id))
  ]);

  const deletedIds: string[] = [];

  /** Keeps retry feedback active until all displayed direct-mode edits and deletions settle. */
  async function trackSaves(saves: Promise<unknown>[]) {
    const save = ++latestSave;
    isSavePending = true;
    const results = await Promise.allSettled(saves);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) logger.error({ at: "NodeContent.save", error: failure.reason });
    if (save !== latestSave) return;
    await waitForHeldEdits(() => [...contentIds, ...deletedIds]);
    if (save !== latestSave || isDestroyed) return;
    isSavePending = false;
    propagateSavingFeedback(
      failure || hasRefusedEdits([...contentIds, ...deletedIds]) ? "error" : "success"
    );
  }

  $effect(() => {
    if (isSavePending) {
      const feedback =
        $heldSavesState === "failing"
          ? "retrying"
          : hasRefusedEdits([...contentIds, ...deletedIds])
            ? "error"
            : "start";
      untrack(() => propagateSavingFeedback(feedback));
    }
  });

  async function handleEvent(event: string, data: any) {
    logger.log({
      at: "node content context",
      event,
      data
    });
    if (!event || isOpenedIncomplete) return;
    if (event === "mention") {
      if (!data.item || !data.location) return;
      await node.mention(data.location, data.item.id);
    } else if (event === "unmention") {
      if (!data.location || !data.id) return;
      await node.unmention(data.location, data.id);
    }
  }
  const contentContext = {
    publish: handleEvent
  };
  setContext(Context.CONTENT, contentContext);

  let focusEventSub: any;
  let isDestroyed = false;
  const noteContentRetryLimit = 10;
  const noteContentRetryDelayMs = 3000;

  /**
   * Reads what storage holds for a note whose page copy has no blocks. The
   * copy can lack them (narrow select, or a local store still downloading);
   * writing a starter block then would replace the note's real content.
   */
  async function readNoteContentStart(id: IRecordId) {
    try {
      const start = resolveNoteContentStart(await readStoredNoteBlocks(id));
      if (start.kind !== "create") {
        logger.warn({
          at: "NodeContent.firstBlock.skipped",
          id,
          start: start.kind
        });
      }
      return start;
    } catch (error) {
      logger.error({ at: "NodeContent.firstBlock.read", id, error });
      return resolveNoteContentStart(undefined);
    }
  }

  /**
   * Loads a note's stored blocks for the editor, or undefined when any block
   * in the stored order can't be read yet (e.g. a local store still
   * downloading): an editor mounted with missing blocks would save a shorter
   * order, or seed a block of its own, over the stored one. This holds in
   * every mode: a block missing from a direct read may not have reached the
   * server yet, or may not be readable by this user, so it is never treated
   * as deleted.
   */
  async function loadStoredNoteBlocks(
    id: IRecordId,
    mdChildOrder: IRecordId[]
  ) {
    try {
      const children = await loadNoteBlocks(mdChildOrder, id);
      if (hasEveryStoredBlock(mdChildOrder, children)) {
        return { mdChildOrder, children };
      }
      logger.warn({
        at: "NodeContent.firstBlock.incomplete",
        id,
        stored: mdChildOrder.length,
        loaded: children.length
      });
    } catch (error) {
      logger.error({ at: "NodeContent.firstBlock.load", id, error });
    }
    return undefined;
  }

  /**
   * Puts loaded blocks on the page copy, or returns false when they couldn't
   * all be loaded.
   */
  function applyStoredNoteBlocks(
    loaded: Awaited<ReturnType<typeof loadStoredNoteBlocks>>
  ) {
    if (!loaded) return false;
    $node.mdChildOrder = loaded.mdChildOrder;
    $node.children = loaded.children as unknown as typeof $node.children;
    return true;
  }

  /**
   * Checks that a note whose page copy has a block order also has every
   * block in it, at every level, and reloads them from storage when it
   * doesn't, so a gap that closes (a local store still downloading) never
   * reaches the editor. A gap that is still there on the last attempt opens
   * the note read-only with its page copy: the order can name a block no
   * longer stored anywhere (legacy imports copied their children lists as
   * they were), so the note is shown rather than left blank, but a missing
   * block is never taken as deleted, so nothing it shows can be saved.
   * Reopening the note checks again. Orders holding block records instead
   * of ids are taken as loaded.
   */
  async function prepareOrderedNoteContent(
    mdChildOrder: unknown[],
    isLastAttempt: boolean
  ) {
    if (!mdChildOrder.every((id) => typeof id === "string")) return true;
    const order = mdChildOrder as IRecordId[];
    if (
      hasEveryStoredBlock(order, ($node.children ?? []) as { id?: unknown }[])
    ) {
      return true;
    }
    const loaded = await loadStoredNoteBlocks($node.id, order);
    if (loaded || !isLastAttempt) return applyStoredNoteBlocks(loaded);
    logger.warn({ at: "NodeContent.blocks.openedIncomplete", id: $node.id });
    isOpenedIncomplete = true;
    return true;
  }

  /**
   * Gets a markdown note ready for the editor: every block of its block
   * order loaded (see {@link prepareOrderedNoteContent}), a starter block
   * for an empty note, or its stored blocks when its page copy has none.
   * Returns false when the note has to wait (blocks not readable yet), so
   * the editor isn't mounted and nothing is written.
   */
  async function prepareNoteContent(isLastAttempt: boolean) {
    if ($node.contentType !== NodeType.NODULAR_MARKDOWN) return true;
    if (Array.isArray($node.mdChildOrder) && $node.mdChildOrder.length > 0) {
      return prepareOrderedNoteContent($node.mdChildOrder, isLastAttempt);
    }
    const start = await readNoteContentStart($node.id);
    if (start.kind === "hold") return false;
    if (start.kind === "load") {
      return applyStoredNoteBlocks(
        await loadStoredNoteBlocks($node.id, start.mdChildOrder)
      );
    }
    const id = generateResourceId(Resource.node);
    const createdBlock = await node.createBlock(id, NodeType.SIMPLE_TEXT, {
      body: ""
    });
    if (createdBlock?.[0]) {
      await node.modify(
        {
          mdChildOrder: [createdBlock[0].id]
        },
        {
          isPreventBackPropagation: true
        }
      );
      $node.mdChildOrder = [createdBlock[0].id];
      $node.children = [createdBlock[0]] as unknown as typeof $node.children;
    }
    return true;
  }

  /**
   * Retries {@link prepareNoteContent} a few times while the note waits for
   * its blocks (e.g. a local store still downloading), until the page closes.
   */
  async function prepareNoteContentWithRetry() {
    for (let attempt = 0; attempt < noteContentRetryLimit; attempt++) {
      if (isDestroyed) return false;
      if (await prepareNoteContent(attempt === noteContentRetryLimit - 1)) {
        return true;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, noteContentRetryDelayMs)
      );
    }
    return false;
  }

  onMount(async () => {
    if (!(await prepareNoteContentWithRetry())) {
      if (!isDestroyed) isPreparationAbandoned = true;
      return;
    }
    if (isDestroyed) return;
    isInitialContentReady = true;
    if (!node.eventStore?.subscribe) return;
    focusEventSub = node.eventStore.subscribe((x: any) => {
      logger.debug({
        at: "Node content - nodeFocusEvent listener",
        x,
        id: $node.id
      });
      if (!x) return;
      const currentAccessMode = determineResourceAccessMode($node.id);
      const clickedAccessMode = navigation.determineClickAccessMode(x.event);
      const isFullScreen = navigation.isFullScreenClick(x.event);
      if (
        clickedAccessMode &&
        (clickedAccessMode !== currentAccessMode || isFullScreen)
      ) {
        navigation.openResource(x.id, clickedAccessMode, {
          isFullScreen,
          origin: $node.id
        });
        node.eventStore.set(undefined);
        return;
      }
      //TODO - temp direct reload instead of within focus
      temp_Focus(x.id, { currentAccessMode });
      node.eventStore.set(undefined);
      return;
    });

    refreshId = Date.now();
  });

  function temp_Focus(
    id: IRecordId,
    params?: {
      currentAccessMode?: AccessMode;
    }
  ) {
    if (id === $node.id) return;

    const currentAccessMode =
      params?.currentAccessMode ?? determineResourceAccessMode($node.id);
    navigation.openResource(id, currentAccessMode, { origin: $node.id });
  }

  onDestroy(() => {
    isDestroyed = true;
    flushHeldSaves();
    if (isSavePending) propagateSavingFeedback("closed");
    reportNoteContentState(node.get().id, contentPane.id, undefined);
    paneEditor?.setContentState(resolveUnmountedNoteContentState(contentState));
    if (focusEventSub && typeof focusEventSub === "function") {
      focusEventSub();
    }
  });

  function refreshCounts(e: any) {
    if (!e) return;
    if (Number.isFinite(e.words)) $node.wordCount = e.words;
    if (Number.isFinite(e.characters)) $node.charCount = e.characters;
  }

  function onMarkdownContentChange(e: CustomEvent) {
    logger.log({ at: "NodeContent - onMarkdownContentChange", ...e.detail });
    if (isOpenedIncomplete) return;
    const block = e.detail.block;
    if (!block.source && !block.id) return;
    const id = block.id ?? block.source;
    const saves: Promise<unknown>[] = [];
    const save = (...edit: Parameters<typeof node.updateBlock>) =>
      saves.push(node.updateBlock(...edit));

    if ("body" in block) {
      save(
        id,
        { body: block.body },
        {
          isDebounced: true,
          debounceKey: "body"
        }
      );
      if (e.detail?.childrenWithStructure && e.detail?.md?.blocks) {
        const parent = e.detail.childrenWithStructure.find((x: any) =>
          x.children.some(resourceInList(id))
        );
        const childrenIds = parent?.children ?? e.detail.root;
        if (childrenIds) {
          const childrenNodes: any[] = e.detail.md.blocks.filter((x: any) =>
            childrenIds.some(resourceInList(x.id))
          );
          const mdText = generateMarkdownText(childrenNodes);
          const parentId = parent?.id ?? $node?.id;
          if (parentId) {
            save(
              parentId,
              { text: mdText },
              {
                isDebounced: true,
                debounceKey: "text"
              }
            );
          }
        }
      }
    } else if ("label" in block) {
      save(
        id,
        { label: block.label },
        {
          isDebounced: true,
          debounceKey: "label"
        }
      );
    } else if ("metadata" in block) {
      save(id, { metadata: block.metadata });
    }

    void trackSaves(saves);
  }

  function onReStructure(e: CustomEvent) {
    logger.log({ at: "NodeContent - onReStructure", ...e.detail });
    if (isOpenedIncomplete) return;
    const inserts = pendingInsertion;
    pendingInsertion = undefined;
    const updates: Parameters<typeof node.updateBlock>[] = [];
    const saveStructure = (...args: Parameters<typeof node.updateBlock>) => {
      if (inserts) updates.push(args);
      else return node.updateBlock(...args);
    };
    try {
      const differences = shallowDiff(previousRootStructure, e.detail.root);
      if (isValidArrayWithData(differences)) {
        const save = saveStructure(
          $node.id,
          { mdChildOrder: deepCopy(e.detail.root) },
          {
            isDebounced: true,
            debounceKey: "mdChildOrder"
          }
        );

        if (save) void trackSaves([save]);
      }
      previousRootStructure = deepCopy(e.detail.root);
      const structure = e.detail.children;
      const scopedParent =
        $node.contentType === NodeType.NODULAR_MARKDOWN
          ? [$node.id]
          : Array.isArray($node.mdParent)
            ? $node.mdParent
            : [];
      structure?.forEach((child: INodeStructure, sortOrder: number) => {
        if (child.factor > hierarchyFactorLimit) {
          saveStructure(
            child.id,
            { sortOrder },
            {
              isDebounced: true,
              debounceKey: "structure"
            }
          );
          return;
        }
        const parent = resolveHeadingParent(child.id, structure, scopedParent);
        saveStructure(
          child.id,
          {
            mdChildOrder: deepCopy(child.children),
            mdParent: deepCopy(parent),
            sortOrder
          },
          {
            isDebounced: true,
            debounceKey: "structure"
          }
        );
      });
    } catch (e) {
      logger.error({
        at: "NodeContent - onReStructure - error",
        error: e
      });
      propagateSavingFeedback("error");
      if (inserts) void trackSaves([node.createBlocks(inserts), Promise.reject(e)]);
      return;
    }
    if (inserts) void trackSaves([node.createBlocks(inserts, { updates, blocks: e.detail.blocks ?? inserts })]);
  }

  /**
   * TODO - disabling direct focus on blocks until all edge cases are handled for node page.
   */
  function onFocus(e: CustomEvent) {
    logger.debug({ at: "NodeContent - onFocus", ...e.detail });
    if (e.detail.id && e.detail.parent) {
      temp_Focus(e.detail.id);
      // node.onFocus(e.detail.id, e.detail.parent);
    }
  }

  function resolveBlockMdParent(detail: {
    mdParent?: IRecordId[];
    parent?: IRecordId[];
  }) {
    if (Array.isArray(detail.mdParent)) return deepCopy(detail.mdParent);
    if (Array.isArray(detail.parent)) return deepCopy(detail.parent);
    return [$node.id];
  }

  function onBlockAction(e: CustomEvent) {
    logger.log({
      at: "NodeContent - onBlockAction",
      action: e.detail.action,
      detail: e.detail
    });
    if (isOpenedIncomplete) return;
    switch (e.detail.action) {
      case BlockAction.INSERT:
        onInsert(e);
        break;
      case BlockAction.INSERT_MANY:
        onInsertMany(e);
        break;
      case BlockAction.CONVERT:
        onConvert(e);
        break;
      case BlockAction.DUPLICATE:
        onDuplicate(e);
        break;
      case BlockAction.DELETE:
        onDelete(e);
        break;
      case BlockAction.DELETE_MANY:
        onDeleteMany(e);
        break;
    }
    async function onInsert(e: CustomEvent) {
      logger.log({ at: "NodeContent - onInsert", ...e.detail });
      const detail = e.detail;
      if (!detail?.id) return;
      const blockType = detail.blockType ?? NodeType.SIMPLE_TEXT;
      const result = await node.createBlock(detail.id, blockType, {
        body: detail.body ?? (blockType === NodeType.SIMPLE_TEXT ? "" : null),
        mdParent: resolveBlockMdParent(detail)
      });
    }

    async function onInsertMany(e: CustomEvent) {
      logger.log({ at: "NodeContent - onInsertMany", ...e.detail });
      const detail = e.detail;
      if (!detail?.blocks) return;
      const mdParent = resolveBlockMdParent(detail);
      const blocks = detail.blocks.map((block: BlockCreateInput) => ({
        ...block,
        mdParent: block.mdParent ?? mdParent
      }));
      if (isSavingNotesDirectly()) pendingInsertion = blocks;
      else await node.createBlocks(blocks);
    }

    /**
     * TODO - copying text - if converting to and from code - text etc
     * @param e
     */
    function onConvert(e: CustomEvent) {
      logger.log({ at: "NodeContent - onConvert", ...e.detail });
      if (e.detail.source && e.detail.toType) {
        if (headingNodeTypes.includes(e.detail.fromType)) {
          node.updateBlock(e.detail.source, {
            contentType: e.detail.toType,
            mdChildOrder: [],
            body: undefined
          });
        } else {
          node.updateBlock(e.detail.source, {
            contentType: e.detail.toType,
            body: undefined
          });
        }
      }
    }

    async function onDuplicate(e: CustomEvent) {
      logger.log({ at: "NodeContent - onDuplicate", ...e.detail });
      const block = e.detail;
      if (!block.id) return;
      const result = await node.createBlock(block.id, block.contentType, {
        body: block.body,
        mdParent: resolveBlockMdParent(block)
      });
    }

    function onDelete(e: CustomEvent) {
      logger.log({ at: "NodeContent - onDelete", e });
      if (!e.detail.source) return;
      deletedIds.push(String(e.detail.source));
      node.deleteBlock(e.detail.source).catch(ignoreReportedSaveError);
    }

    function onDeleteMany(e: CustomEvent) {
      logger.log({ at: "NodeContent - onDeleteMany", ...e.detail });
      if (!e.detail.source) return;
      deletedIds.push(...e.detail.source.map(String));
      node.deleteMany(e.detail.source).catch(ignoreReportedSaveError);
    }
  }
</script>

{#if refreshId}
  {#key refreshId}
    <div
      class="flex flex-col h--full grow pt-2"
      use:wordCounter={{ onUpdate: refreshCounts }}
    >
      {#if isInitialContentReady && $node && ($node.contentType === NodeType.NODULAR_MARKDOWN || ($node.contentType === NodeType.NON_NODULAR_MARKDOWN && "body" in $node) || (headingNodeTypes.includes($node.contentType) && "mdChildOrder" in $node))}
        <NodularMarkdown
          node={$node}
          {mdId}
          params={{
            isReadOnly: isReadOnlyMode || isOpenedIncomplete,
            isPreventFocusOnLoad: true
          }}
          bind:md={$node.md}
          bind:this={markdownRef}
          onChange={onMarkdownContentChange}
          onRestructure={onReStructure}
          {onFocus}
          onAction={onBlockAction}
        />
        <ScrollViewBottomSpacer size={Size.xl} />
      {:else if $node?.contentType === NodeType.WEB_PAGE && $node.clips && $node.clips.length > 0}
        <div class="flex flex-col items-start gap-4">
          <Text content="Clips" style={TextStyle.SECTION_HEADING} />
          <div class="flex flex-col items-start gap-2 overflow-auto">
            {#each $node.clips as clip}
              <div class="bg-bgs2 rounded-md p-2">
                {clip?.body?.text}
              </div>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  {/key}
{/if}
