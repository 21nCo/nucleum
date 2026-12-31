import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
import { buildResourceMenu } from "@nucleum/features/records/resource-menu";
import { Resource } from "@nucleum/datafn/resource.enum";
import { ActiveResourceStore } from "@nucleum/shared-state/resources/active-resource.store";
import { PanelSwitcherMixin } from "@nucleum/shared-state/resources/panelSwitcher.mixin";
import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
import { type IRecordId } from "@nucleum/schema/legacy/data.type";
import { logger } from "@nucleum/client/runtime/logging/logger";
import type {
  IActiveObjective,
  IObjective,
  IObjectiveThumb
} from "@nucleum/features/focus/goals/goal.type";
import { ObjectiveType } from "@nucleum/features/focus/goals/goal.type";
import { updateObjectiveParent } from "@nucleum/features/focus/goals/goal.utils";
import {
  AccessMode,
  ResourceAccessPoint,
  type IResourceMutationParams
} from "@nucleum/datafn/resource.type";
import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
import {
  copyBlockText,
  readCopyMemberships,
  ResourceActions,
  trackCopyEdit,
  writeResourceCopy
} from "@nucleum/features/records/resource.actions";
import {
  ContextMenuType,
  type IContextMenu,
  type IContextMenuItem
} from "@21n/ui/elements/contextMenu/context-menu.type";
import { CollectibleStore } from "@nucleum/features/collections/collectible.store";
import { activeSession } from "@nucleum/features/focus/session.store";
import { get } from "svelte/store";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import context from "@nucleum/client/runtime/context.store";
import { Embed } from "@nucleum/client/runtime/context.type";
import view from "@21n/ui/environment/view.store";
import { resolveCollectionTypes } from "@nucleum/features/collections/collection.utils";
import type { ICollectionExpanded } from "@nucleum/features/collections/collection.type";
import { isTrashedResource, resolveResourceIcon } from "@nucleum/datafn/resource.utils";
import { PointronAction } from "@nucleum/client/config/focus-action.enum";
import { datafn, datafnRuntime } from "@nucleum/datafn/datafn.store";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import type { IMarkdown } from "@nucleum/features/memory/markdown/md.type";

function pruneUndefined(input: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined)
  );
}

export class ActiveObjectiveStore extends CollectibleStore<
  IObjective,
  IActiveObjective
> {
  private readonly modifiedFields = new Map<keyof IObjective, {
    confirmed: unknown;
    pending: { revision: symbol; value: unknown }[];
  }>();

  constructor(objectiveId: IRecordId) {
    super(objectiveId);
  }

  async modify(val: Partial<IObjective>, params?: IResourceMutationParams) {
    const shouldUpdateActive = !params?.isPreventBackPropagation;
    const previous = shouldUpdateActive ? this.get() : undefined;
    const fields = Object.keys(val) as (keyof IObjective)[];
    const revision = Symbol();
    if (previous) {
      for (const field of fields) {
        const changes = this.modifiedFields.get(field) ?? { confirmed: previous[field], pending: [] };
        changes.pending.push({ revision, value: val[field] });
        this.modifiedFields.set(field, changes);
      }
      this.update((prev) => ({ ...prev, ...val }));
    }
    let saved = false;
    try {
      saved = await trackCopyEdit(this.id, datafn.objective.mutate({
        operation: "merge",
        id: this.id.toString(),
        record: pruneUndefined({
          id: this.id.toString(),
          ...val
        } as Record<string, unknown>),
        context: params?.context,
        debounceKey: params?.debounceKey,
        debounceMs: params?.isDebounced ? 1500 : undefined,
        system: params?.isModifyAsSystem
      }).then((result) => {
        if (result) assertDatafnMutationSucceeded(result);
        return Boolean(result);
      }));
    } finally {
      if (previous) this.settleEdits(fields, revision, saved);
    }
  }

  /** A confirmed write supersedes older drafts, while a refusal only removes itself. */
  private settleEdits(fields: (keyof IObjective)[], revision: symbol, saved: boolean) {
    const current = this.get();
    const rollback = new Map<keyof IObjective, unknown>();
    for (const field of fields) {
      const changes = this.modifiedFields.get(field);
      if (!changes) continue;
      const latest = changes.pending.at(-1);
      const index = changes.pending.findIndex((edit) => edit.revision === revision);
      if (index < 0) continue;
      if (saved) {
        changes.confirmed = changes.pending[index].value;
        changes.pending.splice(0, index + 1);
      } else {
        changes.pending.splice(index, 1);
        if (latest?.revision === revision && Object.is(current[field], latest.value)) {
          const remaining = changes.pending.at(-1);
          rollback.set(field, remaining ? remaining.value : changes.confirmed);
        }
      }
      if (!changes.pending.length) this.modifiedFields.delete(field);
    }
    if (rollback.size) this.set({ ...current, ...Object.fromEntries(rollback) });
  }

  async init(
    accessMode: AccessMode | undefined,
    params?: {
      isInEditMode?: boolean;
      linkSearchParam?: string;
      panel?: string;
    }
  ) {
    logger.log({ at: "ActiveObjectiveStore.init", id: this.id, params });
    try {
      const result = (await datafn.objective.select(this.id.toString(), {
        select: ["*", "children.*", "parent.*", "collections"],
        metadata: {
          includeTrashed: true,
          includeArchived: true
        }
      })) as IObjective | undefined;
      if (!result) {
        this.set({
          id: this.id,
          label: "",
          type: ObjectiveType.INDEFINITE,
          updatedAt: new Date(),
          createdAt: new Date(),
          accessMode,
          panel: params?.panel ?? ResourcePanelType.DEFAULT,
          defaultPanel: ResourcePanelType.DEFAULT,
          switchPanel: () => {},
          closeEditMode: () => {},
          ...(params?.isInEditMode && { isInEditMode: true }),
          isPageLoading: false
        } as IActiveObjective);
        return;
      }
      let types: ICollectionExpanded[] = [];
      if (result.collections && result.collections.length > 0)
        types = await resolveCollectionTypes(result.collections);

      this.set({
        ...result,
        types,
        isPageLoading: false,
        accessMode,
        panel: params?.panel ?? ResourcePanelType.DEFAULT,
        defaultPanel: ResourcePanelType.DEFAULT,
        switchPanel: () => {},
        closeEditMode: () => {},
        ...(params?.isInEditMode && { isInEditMode: true })
      });

      appStore.addToRecents({
        record: result,
        type: Resource.objective,
        timestamp: new Date()
      });
      if (params?.linkSearchParam) {
        this.linkCollection(params.linkSearchParam);
      }
    } catch (e) {
      logger.error({
        at: "ActiveObjectiveStore.init",
        id: this.id,
        error: e
      });
    }
  }

  async afterInit() {
    const taskCount = await datafn.task.query({
      count: true,
      select: ["id"],
      filters: {
        objectiveId: this.id.toString()
      }
    });
    if (typeof taskCount?.count !== "number") return;
    this.update((state) => {
      return {
        ...state,
        taskCount: taskCount.count
      };
    });
  }

  switchPanel!: (panel: string) => void;

  static resolve<T extends ActiveResourceStore<any, any>>(
    this: new (id: IRecordId) => T,
    id: IRecordId
  ): T {
    if (!ActiveObjectiveStore.prototype.switchPanel) {
      ActiveObjectiveStore.prototype.switchPanel =
        PanelSwitcherMixin.switchPanel;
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

export type IActiveObjectiveStore = InstanceType<typeof ActiveObjectiveStore>;

const objectiveStaticPanelActions = {
  infoPane: {
    value: ResourcePanelType.DEFAULT,
    icon: "info",
    label: "Info",
    tooltip: "Show info"
  },
  subObjectivesPane: {
    value: ResourcePanelType.SUB,
    icon: resolveResourceIcon(Resource.objective),
    label: "Sub objectives",
    tooltip: "Show sub objectives"
  },
  tasksPane: {
    value: ResourcePanelType.TASKS,
    icon: resolveResourceIcon(Resource.task),
    label: "Tasks",
    tooltip: "Show tasks"
  },
  analyticsPane: {
    value: ResourcePanelType.ANALYTICS,
    icon: "chart",
    label: "Analytics",
    tooltip: "Show analytics"
  },
  activityPane: {
    value: ResourcePanelType.ACTIVITY,
    icon: "activity",
    label: "Activity",
    tooltip: "Show activity"
  },
  propertiesPane: {
    value: ResourcePanelType.PROPERTIES,
    icon: "shapes",
    label: "Properties",
    tooltip: "Show properties"
  },
  linksPane: {
    value: ResourcePanelType.LINKS,
    icon: "link",
    label: "Links",
    tooltip: "Show links"
  }
};

class ObjectiveActions {
  constructor(
    private objective: IObjectiveThumb,
    private accessPoint: ResourceAccessPoint
  ) {}

  share = {
    value: "share",
    icon: "share",
    callback: async () => {}
  };

  focusNow = {
    value: "focusNow",
    label: "Focus now",
    icon: "circle",
    callback: async () => {
      await activeSession.focusObjective(this.objective.id);
    }
  };

  convertToSubObjective = {
    value: PointronAction.CONVERT_TO_SUBOBJECTIVE,
    label: "Convert to sub objective",
    icon: "to-sub",
    callback: async () => {
      requireCommandHost().runAction(PointronAction.SELECT_PARENT_OBJECTIVE, {
        componentParams: {
          src: this.objective,
          action: PointronAction.CONVERT_TO_SUBOBJECTIVE
        }
      });
    }
  };

  moveObjective = {
    value: ResourceActionType.MOVE,
    label: "Move",
    icon: "move",
    callback: async () => {
      requireCommandHost().runAction(PointronAction.SELECT_PARENT_OBJECTIVE, {
        componentParams: {
          src: this.objective,
          action: ResourceActionType.MOVE
        }
      });
    }
  };

  convertToRootObjective = {
    value: PointronAction.CONVERT_TO_ROOT_OBJECTIVE,
    label: "Convert to top level objective",
    icon: "level-up",
    callback: async () => {
      await updateObjectiveParent(this.objective);
    }
  };

  pinToQuickFocus() {
    return {
      value: "pinToQuickFocus",
      label: "Pin to quick focus",
      icon: "circle",
      type: ContextMenuType.SWITCH,
      initialValue: this.objective.isPinnedForQuickFocus,
      callback: async (checked: boolean) => {
        await datafn.objective.mutate({
          operation: "merge",
          id: this.objective.id.toString(),
          record: {
            id: this.objective.id.toString(),
            isPinnedForQuickFocus: checked
          },
          context: this.accessPoint
        });
      }
    };
  }
}

/**
 * An objective's views. At the wide width (three columns) the tasks stay in
 * the body and the views (Overview, Analytics, Links, Activity) switch the
 * right panel. Between that and the phone layout the views take turns in
 * the body, switched from the top bar: Tasks first, then Info. The phone
 * layout keeps its own views.
 */
export function resolvePanelOptions(
  objective: IActiveObjective,
  params?: {
    isConstrainedWidth?: boolean;
    isThreeColumned?: boolean;
  }
) {
  const overview = {
    value: ResourcePanelType.OVERVIEW,
    label: "Overview",
    icon: "overview",
    tooltip: "Show overview"
  };

  let items = [
    objectiveStaticPanelActions.analyticsPane,
    objectiveStaticPanelActions.linksPane,
    objectiveStaticPanelActions.activityPane
  ];

  if (params?.isConstrainedWidth) {
    items.unshift(objectiveStaticPanelActions.tasksPane);
    items.unshift(objectiveStaticPanelActions.subObjectivesPane);
    items.unshift(objectiveStaticPanelActions.infoPane);
  } else if (params?.isThreeColumned === false) {
    items.unshift(objectiveStaticPanelActions.infoPane);
    items.unshift(objectiveStaticPanelActions.tasksPane);
  } else {
    items.unshift(overview);
  }

  return items;
}

/** Gives description editors their own block IDs while preserving embedded records. */
function copyObjectiveDescription(description: IMarkdown | undefined) {
  if (!Array.isArray(description?.blocks)) return description;
  const ids = new Map(description.blocks.map(({ id }) => [
    id.toString(), generateResourceId(Resource.node)
  ]));
  return {
    ...description,
    blocks: description.blocks.map((block) => ({
      ...copyBlockText(block),
      id: ids.get(block.id.toString())!,
      ...(block.childrenHierarchy && {
        childrenHierarchy: block.childrenHierarchy.flatMap((child) =>
          ids.get(child.toString()) ?? []
        )
      })
    }))
  };
}

/** Copies an objective's own fields and memberships, under its current parent. */
async function duplicateObjective(sourceId: IRecordId) {
  const runtime = get(datafnRuntime);
  if (!runtime) throw new Error("The active account changed");
  await datafn.flushAll();
  const source = (await datafn.objective.select(sourceId.toString(), {
    select: ["*"],
    metadata: { includeArchived: true, includeAncestorInactive: true }
  })) as IObjective | undefined;
  if (!source || isTrashedResource(source)) throw new Error("The objective is no longer available");
  const id = generateResourceId(Resource.objective);
  const {
    label, description, type, status, startDate, endDate, spanScale, color,
    subObjectivesLayout, parentId, parentPath
  } = source;
  const { collections, propertyValues } = await readCopyMemberships(runtime, Resource.objective, sourceId);
  if (get(datafnRuntime) !== runtime || datafn.currentNamespace() !== runtime.namespace) {
    throw new Error("The active account changed");
  }
  await writeResourceCopy([{
    ...pruneUndefined({
      label: `${label} (copy)`,
      description: copyObjectiveDescription(description),
      type, status, startDate, endDate,
      spanScale, color, subObjectivesLayout, parentId, parentPath
    }),
    id
  }], collections, propertyValues);
}

export function resolveObjectiveContextMenu(
  objective: IObjectiveThumb,
  accessPoint: ResourceAccessPoint,
  params?: {
    accessPointId?: IRecordId;
    /** Collection the objective is shown in, which "Move to..." takes it out of. */
    collectionId?: IRecordId;
  }
): IContextMenu {
  const resourceActions = new ResourceActions(
    objective as unknown as IObjective,
    {
      accessPoint
    }
  );
  const objectiveActions = new ObjectiveActions(objective, accessPoint);
  const duplicateItems = resourceActions.duplicate(() => duplicateObjective(objective.id));

  let primaryItems: IContextMenuItem[] = [];

  if (accessPoint === ResourceAccessPoint.SELF) {
    primaryItems = [
      resourceActions.star(),
      resourceActions.edit(accessPoint),
      resourceActions.addToCollection(),
      resourceActions.link(),
      resourceActions.copyLink()
    ];
  } else if (
    accessPoint === ResourceAccessPoint.COLLECTION &&
    params?.accessPointId
  ) {
    primaryItems = [
      resourceActions.unlink(params?.accessPointId),
      resourceActions.select(accessPoint, params?.accessPointId),
      resourceActions.star(),
      resourceActions.edit(accessPoint),
      ...duplicateItems,
      resourceActions.copyLink()
    ];
  } else {
    primaryItems = [
      ...resourceActions.selectIfSupported(accessPoint, params?.accessPointId),
      resourceActions.star(),
      resourceActions.addToCollection(),
      ...(accessPoint === ResourceAccessPoint.COLLECTION
        ? resourceActions.moveTo(params?.collectionId)
        : []),
      resourceActions.edit(accessPoint),
      ...duplicateItems,
      resourceActions.copyLink()
    ];
  }
  const isRootObjective =
    !objective.parentId &&
    (!objective.parent ||
      (Array.isArray(objective.parent) && objective.parent?.length === 0));
  if (isRootObjective) {
    primaryItems.push(objectiveActions.convertToSubObjective);
  } else {
    primaryItems.push(
      objectiveActions.convertToRootObjective,
      objectiveActions.moveObjective
    );
  }
  const ctx = get(context);
  const viewStore = get(view);
  const isHandset = ctx.isEmbed && ctx.embed === Embed.HANDSET;
  // The open objective offers its split wherever it can open in one: in
  // landscape, also at a constrained width, which hides the other open items.
  const isSelfSplitShown =
    accessPoint === ResourceAccessPoint.SELF && !viewStore.isPortrait;
  const openingItems = isHandset
    ? []
    : viewStore.isConstrainedWidth
      ? isSelfSplitShown
        ? [resourceActions.openAsSplit()]
        : []
      : [
          ...(accessPoint !== ResourceAccessPoint.SELF || isSelfSplitShown
            ? [resourceActions.openAsSplit()]
            : []),
          resourceActions.maximize()
        ];
  const isCurrentlyFocusing = activeSession.isCurrentFocusItem(objective.id);
  const focusGroup = {
    group: "focus",
    items: [
      ...(isCurrentlyFocusing ? [] : [objectiveActions.focusNow]),
      objectiveActions.pinToQuickFocus()
    ]
  };
  if (accessPoint === ResourceAccessPoint.SELF) {
    return buildResourceMenu({
      state: [resourceActions.star()],
      edit: [
        resourceActions.edit(accessPoint),
        ...resourceActions.rename(),
        ...duplicateItems,
        resourceActions.addToCollection(),
        resourceActions.link(),
        ...(isRootObjective
          ? [objectiveActions.convertToSubObjective]
          : [
              objectiveActions.convertToRootObjective,
              objectiveActions.moveObjective
            ])
      ],
      page: focusGroup,
      view: [objectiveStaticPanelActions.propertiesPane],
      share: [resourceActions.copyLink()],
      open: openingItems,
      danger: [resourceActions.archive(), resourceActions.trash()]
    });
  }
  return [
    {
      group: "primary",
      items: [...primaryItems]
    },
    focusGroup,
    ...(openingItems.length > 0
      ? [{ group: "open", items: openingItems }]
      : []),
    {
      group: "more",
      items: [resourceActions.archive(), resourceActions.trash()]
    }
  ];
}
