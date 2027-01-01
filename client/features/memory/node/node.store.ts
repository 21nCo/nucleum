import {
  READING_WIDTH_OPTIONS,
  ReadingWidth,
  resolveReadingWidth
} from "@nucleum/features/memory/node/reading-width";
import { buildResourceMenu } from "@nucleum/features/records/resource-menu";
import { Resource } from "@nucleum/datafn/resource.enum";
import { isNodeSidePanelOpen } from "@nucleum/features/memory/node/node-layout";
import { LinkType } from "@nucleum/datafn/link.type";
import { type IActiveNode, type INode, type INodeLinkThumb, canHaveTraces, NodeView, headingNodeTypes, mediaNodeTypeList, socialPostNodeTypeList, webNodeTypeList } from "@nucleum/features/memory/node/node.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { requireResourcePanelHost } from "@nucleum/shared-state/resources/resource-panel-host";
import { ActiveResourceStore } from "@nucleum/shared-state/resources/active-resource.store";
import { PanelSwitcherMixin } from "@nucleum/shared-state/resources/panelSwitcher.mixin";
import { activeResourceFilterIgnoreAncestorInactive } from "@nucleum/datafn/resource-filters";
import { AccessMode, ResourceAccessPoint, type IResourceMutationParams } from "@nucleum/datafn/resource.type";
import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
import {
  copyBlockText,
  readCopyMemberships,
  ResourceActions,
  trackCopyEdit,
  writeResourceCopy
} from "@nucleum/features/records/resource.actions";
import { stripResourceMentions } from "@21n/ui/elements/markdown/markdown.utils";
import { get, writable } from "svelte/store";
import { ContextMenuType, type IContextMenu, type IContextMenuItem } from "@21n/ui/elements/contextMenu/context-menu.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { resolveCollectionTypes } from "@nucleum/features/collections/collection.utils";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
import {
  forgetRefusedEdits,
  type HeldChanges,
  isHoldingSaves,
  MAX_CHANGES_PER_REQUEST,
  READ_WAIT_LIMIT_MS,
  readWithHeldChanges,
  resolveUnconfirmedFields,
  saveNoteMutation,
  saveNoteMutations,
  saveNoteTransaction,
  verifyHeldSaveAccount
} from "@nucleum/features/memory/node/held-note-saves";
import {
  generateMarkdownText,
  resolveNodeContentLabel,
  resolveNodeIcon
} from "@nucleum/features/memory/node/node.utils";
import {
  resourceInList,
  isSameResource,
  isRecordId,
  isTrashedResource,
  removeDuplicatesFilter,
  determineResourceType
} from "@nucleum/datafn/resource.utils";
import { isTitleReadOnly } from "@nucleum/features/records/title-rename";
import { ChangedElsewhereError, RefusedSaveError } from "@nucleum/features/records/reported-save-error";
import { resolveTitleSaveQueue } from "@nucleum/features/records/title-save-queue";
import {
  focusNoteEditor,
  type NoteContentState,
  type NoteEditorReveal
} from "@nucleum/features/memory/markdown/note-editor-focus";
import { BASE_CONTEXT_ZONE_PANE } from "@nucleum/shell/topNav/contextZone/context-zone";

import context from "@nucleum/client/runtime/context.store";
import { Embed } from "@nucleum/client/runtime/context.type";
import { isValidArrayWithData } from "@21n/shared-utils/obj.utils";
import { fileStore } from "@nucleum/shared-state/files/file.store";
import { recursivelyExtractAllChildrenIntoArray } from "@nucleum/features/memory/markdown/markdown.utils";
import view from "@21n/ui/environment/view.store";
import { CollectibleStore } from "@nucleum/features/collections/collectible.store";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import type { ILink } from "@nucleum/datafn/link.type";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { datafn, datafnRuntime } from "@nucleum/datafn/datafn.store";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { insertCapturedNodes } from "@nucleum/features/memory/capture/capture-persistence";
import {
  canCreateFirstBlock,
  hasEveryStoredBlock,
  readStoredNoteBlocks
} from "@nucleum/features/memory/node/content/first-block";

export const hierarchyFactorLimit = 5;
const defaults: Partial<INode> = {
  metaType: "",
  contentType: NodeType.UNKNOWN
};

type NodeWithExpandedChildren = INode & {
  children?: INode[];
};

type PlannedNoteBlock = {
  id: IRecordId;
  block: NodeWithExpandedChildren;
  parents: IRecordId[];
  children: PlannedNoteBlock[];
};

function linkId(from: IRecordId, to: IRecordId, linkType: LinkType = LinkType.DIRECT) {
  return `${from.toString()}|${to.toString()}|${linkType}`;
}

function isNodeId(id: IRecordId | undefined) {
  return id?.toString().startsWith(`${Resource.node}:`);
}

function normalizeNodeRelationLink(sourceId: IRecordId, row: Record<string, any>) {
  const from = (row.in ?? row.from ?? sourceId).toString();
  const to = (row.out ?? row.to ?? row.id)?.toString();
  if (!to) return undefined;
  const metadata = row.$relation_metadata ?? row;
  const linkType = metadata.linkType ?? LinkType.DIRECT;
  return {
    id: linkId(from, to, linkType),
    in: from,
    out: to,
    linkType,
    tags: metadata.tags ?? [],
    location: metadata.location,
    metadata: metadata.metadata,
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt,
    createdBy: metadata.createdBy,
    updatedBy: metadata.updatedBy
  } as ILink;
}

function pruneUndefined(input: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined)
  );
}

function resolveDate(value: unknown) {
  if (value instanceof Date) return value;
  if (typeof value === "number" || typeof value === "string")
    return new Date(value);
  return undefined;
}

function normalizeNodeRecord(input: Record<string, unknown>) {
  const record = { ...input } as Record<string, unknown>;
  const createdAt = resolveDate(record.createdAt);
  const updatedAt = resolveDate(record.updatedAt);
  if (createdAt) record.createdAt = createdAt;
  record.updatedAt = updatedAt ?? createdAt ?? new Date();
  return record as unknown as INode;
}

function normalizeMdChildOrderIds(mdChildOrder: unknown) {
  if (!Array.isArray(mdChildOrder)) return [];
  return mdChildOrder
    .map((child) => {
      if (typeof child === "string") return child;
      if (child && typeof child === "object" && "id" in child) {
        return (child as { id?: unknown }).id;
      }
      return undefined;
    })
    .filter((child): child is IRecordId => typeof child === "string");
}

function resolveMarkdownParentFields(mdParent: unknown) {
  if (!Array.isArray(mdParent)) return {};
  const parents = mdParent.filter(
    (parent): parent is IRecordId => typeof parent === "string"
  );
  const parent = parents[parents.length - 1];
  if (!parent) return { parent: undefined, parentPath: undefined };
  return {
    parent,
    parentPath: parents.join("-")
  };
}

function resolveBlockParentFields(mdParent: unknown, fallbackParent: IRecordId) {
  const parentChain = Array.isArray(mdParent)
    ? mdParent.filter(
        (parent): parent is IRecordId => typeof parent === "string"
      )
    : [];
  const resolvedMdParent =
    parentChain.length > 0 ? parentChain : [fallbackParent];
  return {
    mdParent: resolvedMdParent,
    ...resolveMarkdownParentFields(resolvedMdParent)
  };
}

async function queryNodes(params: any) {
  const result = await datafn.node.query(params);
  return (result.data ?? []).map(normalizeNodeRecord);
}

async function selectNode(
  id: IRecordId,
  select?: string[],
  params?: { signal?: AbortSignal }
) {
  const result = (await datafn.node.select(id.toString(), {
    select,
    signal: params?.signal,
    metadata: {
      includeTrashed: true,
      includeArchived: true,
      includeAncestorInactive: true
    }
  })) as Record<string, unknown> | undefined;
  if (!result) return undefined;
  return normalizeNodeRecord(result);
}

async function expandNodeMdChildOrder(
  mdChildOrder: Array<IRecordId | INode>,
  held: HeldChanges,
  parentId?: IRecordId,
  select = ["*", "parent.*", "file.*"],
  seen = new Set<IRecordId>()
): Promise<INode[]> {
  if (mdChildOrder.some((child) => child && typeof child === "object")) {
    return nestExpandedNodeChildren(
      mdChildOrder.filter(Boolean) as INode[],
      parentId
    );
  }
  const childIds = mdChildOrder
    .filter(
      (childId): childId is IRecordId =>
        typeof childId === "string" && !seen.has(childId)
    )
    .map((childId) => {
      seen.add(childId);
      return childId;
    });
  if (childIds.length === 0) return [];
  const childRecords: INode[] = [];
  const pageSize = 100;
  for (let offset = 0; offset < childIds.length; offset += pageSize) {
    const ids = childIds.slice(offset, offset + pageSize);
    childRecords.push(...await queryNodes({
      select,
      filters: { id: { $in: ids } },
      limit: ids.length,
      metadata: {
        includeTrashed: true,
        includeArchived: true,
        includeAncestorInactive: true
      }
    }));
  }
  const childById = new Map(
    [
      ...held.unsavedBlocks(childIds).map((block) => normalizeNodeRecord({ file: null, ...block })),
      ...childRecords
    ].map((child) => [child.id.toString(), held.apply(child)])
  );
  const nodes = (
    await Promise.all(
      childIds.map(async (childId) => {
        const child = childById.get(
          childId.toString()
        ) as NodeWithExpandedChildren | undefined;
        if (!child) return undefined;
        if (child.mdChildOrder && Array.isArray(child.mdChildOrder)) {
          child.children = await expandNodeMdChildOrder(
            child.mdChildOrder,
            held,
            child.id,
            select,
            seen
          );
        }
        return child;
      })
    )
  ).filter(Boolean) as INode[];
  return nodes;
}

function resolveDirectNodeParentId(child: INode) {
  if (typeof child.parent === "string") return child.parent;
  if (
    typeof (child as INode & { parentPath?: string }).parentPath === "string"
  ) {
    const parents = (child as INode & { parentPath?: string }).parentPath
      ?.split("-")
      .filter(Boolean);
    return parents?.[parents.length - 1];
  }
  if (Array.isArray(child.mdParent)) {
    const parents = child.mdParent.filter(
      (item): item is IRecordId => typeof item === "string"
    );
    return parents[parents.length - 1];
  }
  return undefined;
}

function nestExpandedNodeChildren(
  children: INode[],
  parentId?: IRecordId
): INode[] {
  const byId = new Map(
    children.map((child) => [child.id, { ...child, children: [] as INode[] }])
  );
  const roots: INode[] = [];
  for (const child of byId.values()) {
    const directParentId = resolveDirectNodeParentId(child);
    const parent = directParentId ? byId.get(directParentId) : undefined;
    if (parent) {
      parent.children = [...(parent.children ?? []), child];
    } else if (!parentId || directParentId === parentId) {
      roots.push(child);
    }
  }
  return roots.length > 0 ? roots : children;
}

/** Loads a note's blocks, nested as the editor expects, from its stored block order. */
export function loadNoteBlocks(mdChildOrder: IRecordId[], noteId: IRecordId, select?: string[]) {
  return readWithHeldChanges((held) => expandNodeMdChildOrder(mdChildOrder, held, noteId, select));
}

/** Copies the note and its block tree, preserving references to external media. */
async function duplicateNote(sourceId: IRecordId) {
  const runtime = get(datafnRuntime);
  if (!runtime) throw new Error("The active account changed");
  await datafn.flushAll();
  const { source, originalOrder, tree, collections, propertyValues, isComplete } = await readWithHeldChanges(async (held) => {
    const stored = await selectNode(sourceId, ["*"]);
    const source = stored && held.apply(stored);
    if (!source || isTrashedResource(source) || source.contentType !== NodeType.NODULAR_MARKDOWN) {
      throw new Error("The note is no longer available");
    }
    const originalOrder = normalizeMdChildOrderIds(source.mdChildOrder);
    const tree = await expandNodeMdChildOrder(originalOrder, held, sourceId, ["*", "file"]) as NodeWithExpandedChildren[];
    const isComplete = originalOrder.length
      ? hasEveryStoredBlock(originalOrder, tree)
      : canCreateFirstBlock(await readStoredNoteBlocks(sourceId));
    const { collections, propertyValues } = await readCopyMemberships(runtime, Resource.node, sourceId);
    return {
      source, originalOrder, tree, collections, isComplete,
      propertyValues: held.apply({ id: sourceId, propertyValues }).propertyValues
    };
  }, READ_WAIT_LIMIT_MS, {
    onUnverifiedAccount: () => {
      throw new Error("The account for the unsaved changes could not be confirmed");
    }
  });
  if (!isComplete) throw new Error("The note's blocks are not fully available");
  const id = generateResourceId(Resource.node);

  const planned: PlannedNoteBlock[] = [];
  function planBlocks(
    blocks: NodeWithExpandedChildren[],
    parents: IRecordId[]
  ): PlannedNoteBlock[] {
    return blocks.filter((block) => !isTrashedResource(block)).map((block) => {
      if (block.file !== null && typeof block.file !== "string") {
        throw new Error("A block's attachment could not be read");
      }
      const id = generateResourceId(Resource.node);
      const copy: PlannedNoteBlock = { id, block: copyBlockText(block), parents, children: [] };
      planned.push(copy);
      copy.children = planBlocks(block.children ?? [], [...parents, id]);
      return copy;
    });
  }

  const copies = planBlocks(tree, [id]);
  const copyIds = new Map(planned.map(({ block, id }) => [block.id, id]));
  const remapOrder = (order: unknown) =>
    normalizeMdChildOrderIds(order).flatMap((id) => {
      const mapped = copyIds.get(id);
      return mapped ? [mapped] : [];
    });

  const copySearchText = (blocks: PlannedNoteBlock[]) =>
    generateMarkdownText(blocks.map(({ block }) => ({
      ...block,
      body: block.contentType === NodeType.SIMPLE_TEXT && typeof block.body !== "string"
        ? ""
        : block.body ?? { text: "" }
    })) as Parameters<typeof generateMarkdownText>[0]);
  const note = {
    id,
    metaType: "",
    label: `${stripResourceMentions(source.label) ?? ""} (copy)`,
    contentType: source.contentType,
    body: copyBlockText(source).body,
    text: copySearchText(copies),
    cover: source.cover,
    avatar: source.avatar,
    notes: stripResourceMentions(source.notes),
    config: source.config,
    mdChildOrder: remapOrder(originalOrder)
  };
  const blocks = planned.map(({ block, id: blockId, parents, children }) => ({
    id: blockId,
    metaType: "",
    body: block.body,
    label: block.label,
    contentType: block.contentType,
    metadata: block.metadata,
    notes: stripResourceMentions(block.notes),
    url: block.url,
    file: block.file ?? undefined,
    cover: block.cover,
    avatar: block.avatar,
    config: block.config,
    text: children.length ? copySearchText(children) : undefined,
    sortOrder: block.sortOrder,
    creationContext: id,
    mdParent: parents,
    ...resolveMarkdownParentFields(parents),
    mdChildOrder: remapOrder(block.mdChildOrder)
  }));
  const context = ResourceActionType.DUPLICATE;
  if (get(datafnRuntime) !== runtime || datafn.currentNamespace() !== runtime.namespace) {
    throw new Error("The active account changed");
  }
  await writeResourceCopy([note, ...blocks], collections, propertyValues, (batch) =>
    insertCapturedNodes(batch, { context, deferRelations: true })
  );
}

async function fetchNode(id: IRecordId, held: HeldChanges) {
  const stored = (await selectNode(id, [
    "*",
    "parent.*",
    "file.*",
    "collections",
    "mdChildOrder"
  ])) as NodeWithExpandedChildren | undefined;
  const response = stored && held.apply(stored);
  if (response?.mdChildOrder && Array.isArray(response.mdChildOrder)) {
    response.children = await expandNodeMdChildOrder(
      response.mdChildOrder,
      held,
      response.id
    );
  }
  return response;
}

async function queryNodeLinksForNode(id: IRecordId) {
  const nodeId = id.toString();
  const relationQuery = {
    select: ["#"],
    metadata: {
      includeTrashed: true,
      includeArchived: true
    }
  };
  const [outgoingResult, incomingResult] = (await Promise.all([
    datafn.node.relation("links").query(nodeId, relationQuery),
    datafn.node.relation("backlinks").query(nodeId, relationQuery)
  ])) as Array<{
    data?: Record<string, any>[];
  }>;
  const outgoing =
    (outgoingResult.data ?? [])
      .map((row) => normalizeNodeRelationLink(nodeId, row))
      .filter((link): link is ILink => Boolean(link));
  const incoming =
    (incomingResult.data ?? [])
      .map((row) => normalizeNodeRelationLink(nodeId, row))
      .filter((link): link is ILink => Boolean(link))
      .filter((link) => link.out?.toString() === nodeId);
  return Array.from(
    new Map(
      [...outgoing, ...incoming]
        .filter(
          (link) =>
            link.in?.toString() === nodeId || link.out?.toString() === nodeId
        )
        .filter((link) => {
          const linkedId = link.in?.toString() === nodeId ? link.out : link.in;
          return isNodeId(linkedId);
        })
        .map((link) => [link.id.toString(), link])
    ).values()
  );
}

export async function downloadNode(node: IRecordId | INode) {
  let file;
  if (isRecordId(node)) {
    const result = await selectNode(node as IRecordId);
    if (result?.file) {
      file = result.file;
    }
  } else if (typeof node === "object" && "file" in node) {
    file = node.file;
  }
  if (file) {
    return fileStore.download(file);
  }
}

/**
 * Node lifecycle hook for archive. DataFn maintains `isAncestorInactive` on
 * descendant nodes through the `parent` relation's `inheritsInactive`, so the
 * hook writes nothing.
 */
export async function onNodeArchive(_ids: IRecordId[]): Promise<void> {}

/**
 * Node lifecycle hook for unarchive. DataFn recomputes `isAncestorInactive` on
 * descendant nodes from their ancestor chain, so another inactive ancestor
 * keeps them inactive and the hook writes nothing.
 */
export async function onNodeUnarchive(_ids: IRecordId[]): Promise<void> {}

/**
 * Node lifecycle hook for trash. DataFn maintains `isAncestorInactive` on
 * descendant nodes, so the hook writes nothing.
 */
export async function onNodeTrash(_ids: IRecordId[]): Promise<void> {}

/**
 * Node lifecycle hook for restore. DataFn recomputes `isAncestorInactive` on
 * descendant nodes from their ancestor chain, so another inactive ancestor
 * keeps them inactive and the hook writes nothing.
 */
export async function onNodeRestore(_ids: IRecordId[]): Promise<void> {}

export type IActiveNodeStore = InstanceType<typeof ActiveNodeStore>;

export class ActiveNodeStore extends CollectibleStore<
  INode,
  IActiveNode
> {
  eventStore: any;

  constructor(node: IRecordId) {
    super(node);
    this.eventStore = resolveActiveNodeEventStore(node.toString());
  }

  /**
   *
   * For changes to markdown child order - using isModifyAsSystem: true in additionalParams - since when structure changes are happeneing - currently structure is being updated for all heading nodes in the markdown and therefore all of the heading nodes are being perceived as recents in recentStore due to updatedAt being updated.
   *
   * @param id
   * @param changedProps
   * @returns
   */
  updateBlockPropagator = async (
    id: IRecordId,
    changedProps: Partial<INode>,
    params?: IResourceMutationParams
  ) => {
    logger.log({
      at: "ActiveNodeStore.updateBlockPropagator",
      changedProps,
      id: id.toString()
    });
    if ("mdChildOrder" in changedProps) {
      const childIds = normalizeMdChildOrderIds(changedProps.mdChildOrder);
      const node = this.get();
      const markdownBlocks = node.md?.blocks ?? node.blocks ?? [];
      const childrenNodes = markdownBlocks.filter(
        (x) => x.id && childIds.some(resourceInList(x.id))
      );

      const readCurrentNode = () => datafn.node.query({
        filters: { id },
        limit: 1,
        metadata: {
          includeTrashed: true,
          includeArchived: true
        }
      } as any);
      if (!isHoldingSaves() && !(await readCurrentNode()).data?.[0]) return;
      const mdText = generateMarkdownText(childrenNodes);
      logger.log({
        at: "ActiveNodeStore.updateBlockPropagator - end",
        changedProps,
        mdText,
        id: id.toString()
      });
      const result = await saveNoteMutation(Resource.node, {
        operation: "merge",
        id,
        record: pruneUndefined({
          id,
          ...changedProps,
          mdChildOrder: childIds,
          text: mdText
        } as Record<string, unknown>),
        context: params?.context,
        debounceKey: params?.debounceKey,
        debounceMs: params?.isDebounced ? 1500 : undefined,
        system: params?.isModifyAsSystem ?? true
      });
      return result;
    }
    const result = await saveNoteMutation(Resource.node, {
      operation: "merge",
      id,
      record: pruneUndefined({
        id,
        ...changedProps,
        ...resolveMarkdownParentFields(changedProps.mdParent)
      } as Record<string, unknown>),
      context: params?.context,
      debounceKey: params?.debounceKey,
      debounceMs: params?.isDebounced ? 1500 : undefined,
      system: params?.isModifyAsSystem
    });
    return result;
  };

  /** Saves an editor draft that needs to know whether the write was accepted. */
  modifyChecked(val: Partial<INode>) {
    return this.modify(val, undefined, true);
  }

  modify(val: Partial<INode>, params?: IResourceMutationParams, requireSuccess = false) {
    const shouldUpdateActive = !params?.isPreventBackPropagation;
    const previous =
      shouldUpdateActive && !params?.isDebounced ? this.get() : undefined;
    const wasHolding = isHoldingSaves();
    const runtime = wasHolding ? get(datafnRuntime) : undefined;
    const unconfirmed = wasHolding ? resolveUnconfirmedFields(String(this.id)) : undefined;
    if (shouldUpdateActive) {
      this.update((prev) => ({ ...prev, ...val }) as IActiveNode);
    }
    const savedLabel = this.get()?.label;
    const write = this.updateBlockPropagator(this.id, val, params);
    const checked = write.then((result) => {
      if (result) assertDatafnMutationSucceeded(result);
    }, async (error) => {
      if (previous && (!wasHolding || get(datafnRuntime) === runtime) && !(error instanceof ChangedElsewhereError)) {
        const refused = error instanceof RefusedSaveError;
        const keepTitle = refused && previous.isInEditMode && "label" in val;
        const reopen = keepTitle && previous.label === savedLabel &&
          !this.get().isInEditMode && await verifyHeldSaveAccount(runtime?.namespace);
        if (wasHolding && get(datafnRuntime) !== runtime) throw error;
        const current = this.get();
        const label = current.label;
        const restored = typeof label === "string" && label !== savedLabel
          ? { ...previous, label }
          : { ...previous };
        if (unconfirmed) {
          const keys = (Object.keys(val) as (keyof INode)[]).filter(
            (key) => !unconfirmed.has(key) && current[key] === val[key]
          );
          forgetRefusedEdits(String(this.id), keys.filter(
            (key) => previous[key] !== val[key] && !(keepTitle && key === "label")
          ));
          const reverted = Object.fromEntries(keys.map((key) => [key, restored[key]]));
          Object.assign(restored, current, reverted);
          if ("label" in val && (!refused || (reopen && label === savedLabel)))
            restored.isInEditMode = previous.isInEditMode;
        }
        this.set(restored);
      }
      throw error;
    });
    trackCopyEdit(this.id, checked);
    if (requireSuccess) return checked;
    const save = write.then(() => {});
    void save.catch(() => {});
    return save;
  }

  /** Holds a note title from the first keystroke in direct mode. */
  holdLabel = (label: string | undefined) => {
    if (!isHoldingSaves()) return;
    const queue = resolveTitleSaveQueue(String(this.id));
    queue.heldEditRevision++;
    queue.refusedTitle.set(undefined);
    this.modify(
      { label: (label ?? "").trim() },
      { isDebounced: true, isPreventBackPropagation: true }
    ).catch(() => undefined);
  };

  init = async (params: {
    accessMode?: AccessMode;
    accessPoint: ResourceAccessPoint;
    panel?: ResourcePanelType;
  }) => {
    logger.log({ at: "ActiveNodeStore.init", id: this.id });
    try {
      const node = await readWithHeldChanges((held) => fetchNode(this.id, held));
      if (!node || !node.id) {
        return {
          error: "Node not found"
        };
      }
      const defaultPanel =
        node.contentType === NodeType.NODULAR_MARKDOWN ||
        headingNodeTypes.includes(node.contentType)
          ? ResourcePanelType.CONTENT
          : ResourcePanelType.OVERVIEW;
      this.set({
        ...node,
        defaultPanel,
        accessMode: params.accessMode,
        panel: params.panel ?? defaultPanel,
        switchPanel: (panel?: string) => {
          this.update((prev) => ({ ...prev, panel: panel ?? prev.panel }));
        },
        closeEditMode: () => {
          this.update((prev) => ({ ...prev, isInEditMode: false }));
        }
      } as IActiveNode);
      if (
        params.accessPoint === ResourceAccessPoint.CALENDAR ||
        !node.metaType
      ) {
        appStore.addToRecents({
          record: node,
          type: Resource.node,
          timestamp: new Date()
        });
      }
      let blocks: INode[] = [];
      if (
        node.contentType === NodeType.NODULAR_MARKDOWN ||
        headingNodeTypes.includes(node.contentType)
      ) {
        blocks = recursivelyExtractAllChildrenIntoArray(
          node as IActiveNode
        ) as INode[];
      }
      if (blocks.some((x) => !x?.id)) {
        return {
          error: "Node has invalid blocks"
        };
      }
      let types: any[] = [];
      if (params.accessPoint !== ResourceAccessPoint.CALENDAR) {
        types = await resolveCollectionTypes(node.collections ?? []);
      }
      this.update((n) => {
        n.types = types;
        n.blocks = blocks;
        return n;
      });
    } catch (e) {
      logger.error({ at: "node.store fetch", e });
    }
  };

  afterInit = async () => {
    try {
      const node = this.get();
      const linksResult = await queryNodeLinksForNode(this.id);
      if (linksResult && isValidArrayWithData(linksResult)) {
        let uniqueLinkIds = new Set();
        linksResult.forEach((x: ILink) => {
          const id = x.in.toString() === this.id ? x.out : x.in;
          uniqueLinkIds.add(id);
        });
        const links: INodeLinkThumb[] = Array.from(uniqueLinkIds).map((id) => {
          const allLinks = linksResult.filter(
            (y) => y.out === id || y.in === id
          );
          return {
            linkedTo: id,
            links: allLinks.map((y) => ({
              id: y.id,
              linkType: y.linkType,
              direction: y.in.toString() === this.id ? "outgoing" : "incoming",
              tags: y.tags
            })),
            tags: allLinks
              .map((y) => y.tags)
              .flat()
              .filter(Boolean)
              .filter(removeDuplicatesFilter)
          } as INodeLinkThumb;
        });
        this.update((n) => {
          n.links = links;
          return n;
        });
      }
      /**
       * Bookmarks are a note's children: a video's for its filmstrip, and a
       * YouTube channel's saved videos too.
       */
      const hasSavedChildren =
        canHaveTraces.includes(node.contentType) ||
        node.contentType === NodeType.VIDEO ||
        node.contentType === NodeType.YOUTUBE_CHANNEL;
      if (hasSavedChildren) {
        const result = await queryNodes({
          filters: {
            parent: this.id.toString()
          }
        });
        let clips: any[] = [];
        if (result && isValidArrayWithData(result)) {
          clips = result.filter(activeResourceFilterIgnoreAncestorInactive);
        }
        if (
          [NodeType.YOUTUBE_VIDEO, NodeType.YOUTUBE_SHORT].includes(
            node.contentType
          ) &&
          clips &&
          Array.isArray(clips)
        ) {
          clips.sort((a, b) => a.body.timestamp - b.body.timestamp);
        }
        this.update((n) => {
          n.clips = clips;
          return n;
        });
      }
    } catch (e) {
      logger.error({ at: "ActiveNodeStore.afterInit", error: e });
    }
  };

  updateBlock = (
    id: IRecordId,
    changedProps: any,
    params?: {
      isDebounced?: boolean;
      debounceKey?: string;
    }
  ) => {
    const write = this.updateBlockPropagator(
      id,
      changedProps,
      params?.isDebounced ? {
        isDebounced: true,
        debounceKey: `${id.toString()}-${params.debounceKey ?? "block"}`
      } : undefined
    );
    return trackCopyEdit(this.id, write.then((result) => {
      if (result) assertDatafnMutationSucceeded(result);
      return result;
    }));
  };

  createBlock = async (
    id: IRecordId,
    contentType: any,
    params?: { body?: any; mdParent?: IRecordId[] }
  ) => {
    logger.log({ at: "ActiveNodeStore.createBlock", id, contentType, params });
    await saveNoteMutation(Resource.node, {
      operation: "insert",
      id,
      record: {
        id,
        ...defaults,
        contentType,
        creationContext: this.id,
        ...resolveBlockParentFields(params?.mdParent, this.id),
        body: params?.body,
        label: ""
      }
    });
    return queryNodes({
      filters: { id },
      limit: 1
    });
  };

  createBlocks = async (
    blocks: {
      id: IRecordId;
      contentType: NodeType;
      body: any;
      label?: string;
      mdParent?: IRecordId[];
    }[],
    structure?: {
      updates: Parameters<ActiveNodeStore["updateBlock"]>[];
      blocks: Parameters<typeof generateMarkdownText>[0];
    }
  ) => {
    const inserts = blocks.map((x) => ({
      operation: "insert",
      id: x.id,
      record: {
        id: x.id,
        ...defaults,
        contentType: x.contentType,
        creationContext: this.id,
        ...resolveBlockParentFields(x.mdParent, this.id),
        body: x.body,
        label: x.label ?? ""
      }
    }));
    const inserted = structure && new Map(inserts.map(({ id, record }) => [id, record]));
    if (structure && inserted &&
      inserts.length + structure.updates.filter(([id]) => !inserted.has(id)).length <= MAX_CHANGES_PER_REQUEST) {
      const updates = structure.updates.flatMap(([id, changes]) => {
        const hasOrder = "mdChildOrder" in changes;
        const mdChildOrder = normalizeMdChildOrderIds(changes.mdChildOrder);
        const text = hasOrder ? generateMarkdownText(
          structure.blocks.filter((block) => mdChildOrder.some(resourceInList(block.id)))
        ) : undefined;
        const record = pruneUndefined({
          id, ...changes, ...resolveMarkdownParentFields(changes.mdParent),
          ...(hasOrder && { mdChildOrder, text })
        });
        const insert = inserted.get(id);
        if (insert) Object.assign(insert, record);
        return insert ? [] : [{ operation: "merge", id, system: hasOrder || undefined, record }];
      });
      return saveNoteTransaction(Resource.node, [...inserts, ...updates]);
    }
    await saveNoteMutations(Resource.node, inserts);
    if (structure) return Promise.all(structure.updates.map((args) => this.updateBlock(...args)));
    return queryNodes({
      filters: {
        id: blocks.map((block) => block.id)
      }
    });
  };

  deleteBlock = async (id: IRecordId) => {
    const result = await saveNoteMutation(Resource.node, {
      operation: "trash",
      id
    });
    await onNodeTrash([id]);
    return result;
  };

  deleteMany = async (ids: IRecordId[]) => {
    const result = await saveNoteMutations(
      Resource.node,
      ids.map((id) => ({
        operation: "trash",
        id
      }))
    );
    await onNodeTrash(ids);
    return result;
  };

  mention = async (
    location: string,
    id: string,
    params?: { tags?: IRecordId[] }
  ) => {
    const fromResource = determineResourceType(this.id);
    const toResource = determineResourceType(id);
    const result = await datafn.table(fromResource).mutate({
      operation: "relate",
      id: this.id.toString(),
      relations: {
        links: [
          {
            $ref: id.toString(),
            fromResource: fromResource.toString(),
            toResource: toResource.toString(),
            linkType: LinkType.MENTION,
            location,
            tags: params?.tags
          }
        ]
      }
    } as any);
    if (!result) return;
    this.update((n) => ({
      ...n,
      links: [
        ...(n.links ?? []),
        {
          linkedTo: id,
          linkType: LinkType.MENTION,
          direction: "outgoing",
          id: linkId(this.id, id, LinkType.MENTION)
        }
      ]
    }));
  };
  unmention = async (location: string, id: string) => {
    const fromResource = determineResourceType(this.id);
    const result = await datafn.table(fromResource).mutate({
      operation: "unrelate",
      id: this.id.toString(),
      relations: {
        links: [
          {
            $ref: id.toString(),
            linkType: LinkType.MENTION
          }
        ]
      }
    } as any);
    this.update((n) => ({
      ...n,
      links: n.links?.filter(
        (x) =>
          !(isSameResource(x.linkedTo, id) && x.linkType === LinkType.MENTION)
      )
    }));
  };

  async linkCollection(id: IRecordId) {
    const node = this.get();
    return super.linkCollection(id, node.focusedBlock ?? node.id);
  }

  async unlinkCollection(id: IRecordId) {
    const node = this.get();
    return super.unlinkCollection(id, node.focusedBlock ?? node.id);
  }

  /**
   * Sets the focused block and parent for the focused block.
   *
   * This is triggered in both the cases of focusing from markdown and breadcrumbs.
   *
   * @param id
   * @param parent
   */
  onFocus(id: IRecordId, parent: IRecordId[]) {
    logger.debug({ at: "ActiveNodeStore.onFocus", id, parent });
    //TODO - refresh collections, links, types
    this.update((n) => {
      n.focusedBlock = id;
      n.mdParent = [...parent, id];
      return n;
    });
  }
  unFocus() {
    //TODO - refresh collections, links, types
    this.update((n) => {
      n.focusedBlock = undefined;
      n.mdParent = [];
      return n;
    });
  }

  /**
   * @deprecated - fetching directly in node.fetch
   * @returns
   */
  async fetchLinks() {
    const node = this.get();
    let id = node.id;
    if (node.focusedBlock) id = node.focusedBlock;
    const links = await queryNodeLinksForNode(id);
    const to = links.filter((link) => link.in?.toString() === id.toString());
    const from = links.filter((link) => link.out?.toString() === id.toString());
    const response = {
      from,
      to
    };
    logger.log({ at: "ActiveNodeStore.resolveLinks", response });
    return response;
  }

  /**
   *
   * Note: The md needs to be loaded from NodularMarkdown on init.
   */
  resolveExportContent(): string {
    const node = this.get();
    logger.log({ at: "ActiveNodeStore.resolveExportContent", node });
    if (!node || node?.contentType !== NodeType.NODULAR_MARKDOWN) return "";
    return node.md?.blocks
      ? generateMarkdownText(node.md.blocks, { isIncludeNonSearchBlocks: true })
      : "";
  }

  switchPanel!: (panel: string) => void;

  toggleCoverPicker(val?: boolean) {
    this.update((n) => {
      n.isShowCoverPicker = val ?? !n.isShowCoverPicker;
      return n;
    });
  }

  static resolve<T extends ActiveResourceStore<any, any>>(
    this: new (id: IRecordId) => T,
    id: IRecordId
  ): T {
    if (!ActiveNodeStore.prototype.switchPanel) {
      ActiveNodeStore.prototype.switchPanel = PanelSwitcherMixin.switchPanel;
    }

    const instance = super.resolve.call(this, id) as T & {
      switchPanel?: (panel: string) => void;
    };

    if (!instance.switchPanel) {
      instance.switchPanel = PanelSwitcherMixin.switchPanel;
    }

    return instance as T;
  }
}

const activeNodeEventStores = new Map<string, any>();

export function resolveActiveNodeEventStore(id: string) {
  if (!activeNodeEventStores.has(id)) {
    activeNodeEventStores.set(id, initActiveNodeEventStore(id));
  }
  let val = activeNodeEventStores.get(id);
  return val!;
}

/**
 * Node event store is used as a sub store in active node store to communicate between remote node UI components like in the case of click events from breadcrumbs to relay it to the markdown component.
 * @param id
 * @returns
 */
function initActiveNodeEventStore(id: string) {
  const { subscribe, set, update } = writable<
    { event: MouseEvent; id: string } | undefined
  >();
  return {
    subscribe,
    set,
    update,
    reset: () => {
      set(undefined);
    }
  };
}

const nodeStaticActions = {
  metadataPane: {
    value: ResourcePanelType.METADATA,
    icon: "ph:file-light",
    label: "Metadata",
    tooltip: "Show metadata"
  },
  propertiesPane: {
    value: ResourcePanelType.PROPERTIES,
    icon: "shapes",
    label: "Properties",
    tooltip: "Show properties"
  },
  activityPane: {
    value: ResourcePanelType.ACTIVITY,
    icon: "activity",
    label: "Activity",
    tooltip: "Show activity"
  },
  showForks: {
    value: "forks",
    icon: "ph:git-fork-light",
    tooltip: "Show forks"
  }
};
class NodeActions {
  constructor(private node: INode) {
    this.node = node;
  }

  download = {
    value: "download",
    icon: "ph:download-simple-light",
    callback: async () => {
      const file = this.node.file ?? this.node.body?.file;
      if (
        isRecordId(file) ||
        (typeof file === "object" && isRecordId(file.id))
      ) {
        await fileStore.download(file);
      }
    }
  };
  share = {
    value: "share",
    icon: "share",
    callback: async () => {}
  };
  export = {
    value: "export",
    icon: "share",
    callback: async () => {}
  };
  trashFromClipper = {
    value: ResourceActionType.DELETE,
    icon: "trash",
    callback: async () => {}
  };
  editNotesOnClipper = {
    value: ResourceActionType.EDIT_NOTES,
    label: "Edit notes",
    icon: "note",
    callback: async () => {}
  };
  editLinksOnClipper = {
    value: ResourceActionType.EDIT_LINKS,
    label: "Edit links",
    icon: "link",
    callback: async () => {}
  };
  editTitleOnClipper = {
    value: ResourceActionType.EDIT_TITLE,
    label: "Edit title",
    icon: "text",
    callback: async () => {}
  };
  goToResourceFromClipper = {
    value: ResourceActionType.OPEN,
    label: "Open in app",
    icon: "weblink-two",
    callback: async () => {}
  };

  setCoverPhoto() {
    return {
      value: ResourceActionType.SET_COVER_PHOTO,
      label: "Set cover photo",
      icon: "ph:image",
      callback: async () => {}
    };
  }

  removeCoverPhoto() {
    return {
      value: "removeCoverPhoto",
      label: "Remove cover photo",
      icon: "trash",
      callback: async () => {
        await datafn.node.mutate({
          operation: "merge",
          id: this.node.id,
          record: {
            cover: ""
          }
        });
        toasts.success("Cover photo removed");
      }
    };
  }

  copyHighlightText = {
    value: "copyHighlightText",
    label: "Copy content",
    icon: "copy",
    callback: async () => {
      const text = this.node.text || this.node.mdText || "";
      if (text) {
        await navigator.clipboard.writeText(text);
        toasts.success("Highlight text copied to clipboard");
      }
    }
  };

  sideNotesPane() {
    return {
      value: ResourcePanelType.SIDENOTES,
      icon: this.node.notes ? "note" : "note-blank",
      label: "Side note",
      tooltip: "Side note"
    };
  }

  linksPane() {
    return {
      value: ResourcePanelType.LINKS,
      icon: "link",
      label: "Links",
      tooltip: "Show links",
      count:
        "links" in this.node &&
        this.node.links &&
        Array.isArray(this.node.links) &&
        this.node.links.length > 0
          ? this.node.links?.length
          : undefined
    };
  }

  tracesPane() {
    return {
      value: ResourcePanelType.BOOKMARKS,
      icon: "bookmark",
      label: "Bookmarks",
      tooltip: "Show bookmarks",
      count:
        "clips" in this.node &&
        this.node.clips &&
        Array.isArray(this.node.clips) &&
        this.node.clips.length > 0
          ? this.node.clips?.length
          : undefined
    };
  }

  /** The note's reading width, as a setting in its menu. */
  readingWidthOption() {
    return {
      group: "width",
      option: {
        label: "Width",
        options: READING_WIDTH_OPTIONS,
        value: resolveReadingWidth(this.node.config),
        onChange: async (value: unknown) => {
          await datafn.node.mutate({
            operation: "merge",
            id: this.node.id,
            record: {
              config: {
                readingWidth: value,
                isWidened: value === ReadingWidth.Full
              }
            }
          });
        }
      }
    };
  }
}

/** Modes of an open note whose menu offers Edit: a page and either split. */
const NOTE_EDIT_ACCESS_MODES: ReadonlySet<AccessMode | undefined> = new Set([
  AccessMode.PAGE,
  AccessMode.BESIDE_BASE,
  AccessMode.BESIDE_PAGE
]);

/**
 * Whether an open note's menu offers Edit, which focuses its inline editor:
 * a markdown note open as a page or in a split, whose pane shows the content
 * view (not the bird view), while the note is editable: not in read mode,
 * locked, archived or in trash, and its pane's content shows an editor
 * that takes edits: not while it prepares the note's blocks, nor once it
 * opened without some of them or gave up loading them. A side panel taking
 * the place of the editor in a narrow pane, or the cover picker, does not
 * hide it: Edit brings the editor back first, judged by the state the
 * content last reported, or offered before it first mounts.
 */
function canFocusNoteEditor(
  node: INode,
  accessMode: AccessMode | undefined,
  pane: { isContentView: boolean; contentState?: NoteContentState }
) {
  return (
    node.contentType === NodeType.NODULAR_MARKDOWN &&
    NOTE_EDIT_ACCESS_MODES.has(accessMode) &&
    pane.isContentView &&
    (pane.contentState === undefined || pane.contentState === "ready") &&
    !isTitleReadOnly(node)
  );
}

/**
 * Brings an open note's editor back from whatever editable state hides it
 * in its pane: the cover picker in its place, or a side panel that takes the
 * place of the content in a narrow pane. A side panel beside the content, in
 * a pane wide enough for both, stays open. Says whether that started a
 * navigation, which switching the panel does only while the URL shows
 * another panel for the note.
 */
export function revealNoteEditor(
  node: Pick<IActiveNodeStore, "get" | "toggleCoverPicker" | "switchPanel">,
  params?: { isConstrainedWidth?: boolean }
): NoteEditorReveal {
  const state = node.get();
  if (state.isShowCoverPicker) node.toggleCoverPicker(false);
  if (!params?.isConstrainedWidth || !isNodeSidePanelOpen(state.panel)) {
    return { isNavigating: false };
  }
  const contentPanel = state.defaultPanel ?? ResourcePanelType.DEFAULT;
  const urlPanel = requireResourcePanelHost().readPanel(
    state.id,
    new URL(window.location.href)
  );
  node.switchPanel(contentPanel);
  return { isNavigating: urlPanel !== contentPanel };
}

export function resolveNodeContextMenu(
  node: INode,
  accessPoint: ResourceAccessPoint,
  params?: {
    accessPointId?: IRecordId;
    accessMode?: AccessMode;
    accessPointContext?: string;
    nodeView?: NodeView;
    isConstrainedWidth?: boolean;
    /**
     * Whether the pane shows the note's content view, where its editor is,
     * and not the bird view. Defaults to the content view.
     */
    isContentView?: boolean;
    /**
     * Whether the pane's note content shows an editor that takes edits, as
     * it last reported; undefined before it first mounts. Owned by the
     * pane, as the node store is shared by every view of the note.
     */
    contentState?: NoteContentState;
    /** Pane the menu's note is open in, whose editor its Edit item focuses and whose title Rename does. */
    paneId?: string;
    /**
     * Brings the pane's editor back while an editable state hides it, such
     * as a side panel or the cover picker, and says if it navigated.
     */
    revealEditor?: () => NoteEditorReveal;
  }
): IContextMenu {
  const resourceActions = new ResourceActions(node, {
    accessPoint,
    accessMode: params?.accessMode,
    lifecycle: {
      onArchive: onNodeArchive,
      onUnarchive: onNodeUnarchive,
      onTrash: onNodeTrash,
      onRestore: onNodeRestore
    }
  });
  const nodeActions = new NodeActions(node);
  const paneId = params?.paneId ?? BASE_CONTEXT_ZONE_PANE.id;
  const renameItems = resourceActions.rename(paneId);
  const isMediaNode = node.contentType !== NodeType.NODULAR_MARKDOWN;
  const duplicateItems = isMediaNode
    ? []
    : resourceActions.duplicate(() => duplicateNote(node.id));
  if (accessPoint === ResourceAccessPoint.CLIPPER) {
    return [
      {
        group: "all",
        items: [
          nodeActions.editNotesOnClipper,
          nodeActions.editLinksOnClipper,
          nodeActions.editTitleOnClipper,
          nodeActions.goToResourceFromClipper,
          nodeActions.trashFromClipper
        ]
      }
    ];
  }
  const ctx = get(context);
  const viewStore = get(view);
  let commonGroups: { group: string; items: IContextMenuItem[] }[] = [];
  const moreGroup = {
    group: "more",
    items: [resourceActions.archive(), resourceActions.trash()]
  };
  if (ctx.isEmbed && ctx.embed === Embed.HANDSET) {
    commonGroups = [moreGroup];
  } else if (
    accessPoint === ResourceAccessPoint.SELF &&
    params !== undefined &&
    !params.accessMode &&
    viewStore.isPortrait
  ) {
    commonGroups = [
      {
        group: "open",
        items: [resourceActions.maximize()]
      },
      moreGroup
    ];
  } else {
    commonGroups = [
      {
        group: "open",
        items: [resourceActions.openAsSplit(), resourceActions.maximize()]
      },
      moreGroup
    ];
  }
  const openItems =
    commonGroups.find((group) => group.group === "open")?.items ?? [];
  const dangerItems = moreGroup.items;
  let mediaShareAndExportGroup = {
    group: "shareAndExport",
    items: [
      resourceActions.copyLink(),
      ...(node.url ? [resourceActions.copyExternalLink()] : [])
    ]
  };
  if (
    [...mediaNodeTypeList, NodeType.WEB_SCREENSHOT].includes(node.contentType)
  ) {
    mediaShareAndExportGroup.items.unshift(nodeActions.download);
  }
  const isTextBookmarkOrSocialPost =
    node.contentType === NodeType.WEB_TEXT_BOOKMARK ||
    node.contentType === NodeType.KINDLE_HIGHLIGHT ||
    socialPostNodeTypeList.has(node.contentType);
  if (isTextBookmarkOrSocialPost) {
    mediaShareAndExportGroup.items.unshift(nodeActions.copyHighlightText);
  }
  if (
    (accessPoint === ResourceAccessPoint.NODE_LINKS ||
      accessPoint === ResourceAccessPoint.DEFAULT_RIGHT_PANE_LINKS) &&
    params?.accessPointId
  ) {
    let baseItems = [
      ...duplicateItems,
      resourceActions.copyLink(),
      ...(node.url ? [resourceActions.copyExternalLink()] : [])
    ];
    if (accessPoint === ResourceAccessPoint.NODE_LINKS) {
      baseItems.unshift(
        resourceActions.select(accessPoint, params?.accessPointId)
      );
      if (params?.accessPointContext === LinkType.DIRECT) {
        baseItems.unshift(resourceActions.unlink(params?.accessPointId));
      }
    }
    return [
      {
        group: "all",
        items: [...baseItems]
      },
      ...commonGroups
    ];
  } else if (accessPoint !== ResourceAccessPoint.SELF) {
    let primaryItems = [
      ...resourceActions.selectIfSupported(accessPoint, params?.accessPointId),
      resourceActions.star(),
      resourceActions.addToCollection(),
      resourceActions.link(),
      resourceActions.edit(accessPoint),
      ...duplicateItems,
      ...(isTextBookmarkOrSocialPost ? [nodeActions.copyHighlightText] : []),
      resourceActions.copyLink(),
      ...(node.url ? [resourceActions.copyExternalLink()] : [])
    ];
    if (
      accessPoint === ResourceAccessPoint.COLLECTION &&
      params?.accessPointId
    ) {
      primaryItems = [
        resourceActions.unlink(params?.accessPointId),
        ...resourceActions.moveTo(params?.accessPointId),
        resourceActions.select(accessPoint, params?.accessPointId),
        resourceActions.star(),
        resourceActions.edit(accessPoint),
        ...duplicateItems,
        resourceActions.copyLink(),
        ...(node.url ? [resourceActions.copyExternalLink()] : [])
      ];
    }
    return [
      {
        group: "all",
        items: [...primaryItems]
      },
      ...commonGroups
    ];
  } else if (isMediaNode) {
    return buildResourceMenu({
      state: [resourceActions.star()],
      edit: [
        resourceActions.edit(accessPoint),
        ...renameItems,
        resourceActions.addToCollection(),
        resourceActions.link()
      ],
      view: [
        ...(canHaveTraces.includes(node.contentType)
          ? [nodeActions.tracesPane()]
          : []),
        nodeActions.linksPane(),
        nodeActions.sideNotesPane(),
        nodeStaticActions.propertiesPane,
        nodeStaticActions.metadataPane
      ],
      share: mediaShareAndExportGroup.items,
      open: openItems,
      danger: dangerItems
    });
  } else if (params?.nodeView === NodeView.BIRD) {
    return buildResourceMenu({
      state: [resourceActions.star()],
      edit: [
        ...renameItems,
        ...duplicateItems,
        resourceActions.addToCollection(),
        resourceActions.link()
      ],
      view: [
        nodeActions.linksPane(),
        nodeActions.sideNotesPane(),
        nodeStaticActions.propertiesPane,
        nodeStaticActions.metadataPane
      ],
      share: mediaShareAndExportGroup.items,
      open: openItems,
      danger: dangerItems
    });
  }
  const toggleGroupItems =
    node.contentType === NodeType.NODULAR_MARKDOWN
      ? [resourceActions.starAsToggle(), resourceActions.toggleLock()]
      : [];

  const coverPhotoAction =
    node.contentType === NodeType.NODULAR_MARKDOWN
      ? node.cover
        ? nodeActions.removeCoverPhoto()
        : nodeActions.setCoverPhoto()
      : undefined;
  const editItems = canFocusNoteEditor(node, params?.accessMode, {
    isContentView: params?.isContentView ?? true,
    contentState: params?.contentState
  })
    ? [
        resourceActions.editInline(() =>
          focusNoteEditor(node.id, paneId, params?.revealEditor)
        )
      ]
    : [];
  return buildResourceMenu({
    state: toggleGroupItems,
    isStateToggles: true,
    page: viewStore.isConstrainedWidth
      ? undefined
      : nodeActions.readingWidthOption(),
    edit: [
      ...editItems,
      ...renameItems,
      ...duplicateItems,
      resourceActions.addToCollection(),
      resourceActions.link(),
      ...(coverPhotoAction ? [coverPhotoAction] : [])
    ],
    view: [
      resourceActions.toggleReadMode(),
      resourceActions.toggleFocusMode(),
      nodeStaticActions.propertiesPane,
      nodeActions.sideNotesPane(),
      nodeStaticActions.activityPane,
      nodeStaticActions.metadataPane
    ],
    share: [
      resourceActions.copyLink(),
      ...(node.url ? [resourceActions.copyExternalLink()] : []),
      resourceActions.copyContents()
    ],
    open: openItems,
    danger: dangerItems
  });
}

export function resolveVisibleActions(
  node: INode,
  params?: {
    accessMode?: AccessMode;
    isConstrainedWidth?: boolean;
  }
): IToggleItem[] {
  const nodeActions = new NodeActions(node);
  if (
    (node.contentType === NodeType.NODULAR_MARKDOWN ||
      headingNodeTypes.includes(node.contentType)) &&
    !params?.isConstrainedWidth
  ) {
    return [
      nodeActions.sideNotesPane()
      // nodeActions.showForks
    ];
  } else if (
    (node.contentType === NodeType.NODULAR_MARKDOWN ||
      headingNodeTypes.includes(node.contentType)) &&
    params?.isConstrainedWidth
  ) {
    return [
      nodeActions.linksPane(),
      nodeStaticActions.propertiesPane,
      nodeActions.sideNotesPane()
    ];
  }
  const baseActions: IToggleItem[] = [
    nodeActions.linksPane(),
    nodeStaticActions.propertiesPane,
    nodeActions.sideNotesPane()
  ];
  if (canHaveTraces.includes(node.contentType) && !params?.isConstrainedWidth) {
    baseActions.push(nodeActions.tracesPane());
  }
  return baseActions;
}

/**
 * A note's views. At the wide width the content shows with its right panel
 * beside it, whose views (Overview, Links, Activity) switch at its top. At a
 * constrained width the views take turns in the body: the first is the
 * content itself, named after its type, then the panel's views, with the
 * overview (source, pinned properties, side note, details) as its own view.
 * The phone layout keeps its own views: a markdown note there has no
 * Overview view, as before.
 */
export function resolvePanelOptions(
  node: INode,
  params?: { isConstrainedWidth?: boolean; isOverviewViewShown?: boolean }
) {
  const nodeActions = new NodeActions(node);
  const isConstrained = !!params?.isConstrainedWidth;
  const isMarkdown =
    node.contentType === NodeType.NODULAR_MARKDOWN ||
    headingNodeTypes.includes(node.contentType);
  const contentLabel = resolveNodeContentLabel(node.contentType);
  const overviewView = {
    value: ResourcePanelType.INFO,
    label: "Overview",
    icon: "overview"
  };
  const firstView = isMarkdown
    ? {
        value: ResourcePanelType.CONTENT,
        label: isConstrained ? contentLabel : "Overview",
        icon: isConstrained
          ? node.contentType === NodeType.NODULAR_MARKDOWN
            ? "markdown"
            : "hexagon"
          : "overview"
      }
    : {
        value: ResourcePanelType.OVERVIEW,
        label: isConstrained ? contentLabel : "Overview",
        icon: isConstrained
          ? (resolveNodeIcon(node.contentType) ?? "hexagon")
          : "overview"
      };
  const isOverviewViewShown =
    isConstrained &&
    (isMarkdown
      ? !!params?.isOverviewViewShown
      : [...mediaNodeTypeList, ...webNodeTypeList].includes(node.contentType));
  const baseActions: IToggleItem[] = [
    firstView,
    ...(isOverviewViewShown ? [overviewView] : []),
    nodeActions.linksPane(),
    nodeStaticActions.activityPane
  ];
  return baseActions;
}
