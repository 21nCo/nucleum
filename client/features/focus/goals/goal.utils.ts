import {
  ObjectiveStatus,
  ObjectiveType,
  type IObjective,
  type IObjectiveThumb,
  type ObjectiveStatusValue,
  type ObjectiveTypeValue
} from "@nucleum/features/focus/goals/goal.type";
import {
  isSameResource,
  resourceInList
} from "@nucleum/datafn/resource.utils";
import { datafn } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { getFocusAccountSession } from "@nucleum/features/focus/preferences.store";

export function resolveObjectiveTypeIcon(
  type: ObjectiveType | ObjectiveTypeValue
) {
  switch (type) {
    case ObjectiveType.INDEFINITE:
      return "infinity";
    case ObjectiveType.DEFINITE:
      return "timer";
  }
}

export function resolveObjectiveTypeLabel(
  type: ObjectiveType | ObjectiveTypeValue
) {
  switch (type) {
    case ObjectiveType.INDEFINITE:
      return "Indefinite";
    case ObjectiveType.DEFINITE:
      return "Definite";
  }
}

export function resolveObjectiveSubTypesForSwitcher(
  isLowerCaseValue: boolean = false
) {
  const objectiveTypes = [ObjectiveType.INDEFINITE, ObjectiveType.DEFINITE].map(
    (x) => {
      return {
        label: resolveObjectiveTypeLabel(x),
        value: isLowerCaseValue ? x.toLowerCase() : x,
        icon: resolveObjectiveTypeIcon(x)
      };
    }
  );
  return objectiveTypes;
}

export function resolveObjectiveStatusIcon(
  status: ObjectiveStatus | ObjectiveStatusValue
) {
  switch (status) {
    case ObjectiveStatus.NOT_STARTED:
      return "circle";
    case ObjectiveStatus.IN_PROGRESS:
      return "hourglass";
    case ObjectiveStatus.COMPLETED:
      return "check-circle";
    default:
      return "circle";
  }
}

export function resolveObjectiveColor(objective?: IObjectiveThumb) {
  if (objective?.color) return objective.color;
  else if (
    objective?.parent &&
    Array.isArray(objective?.parent) &&
    objective?.parent?.length > 0 &&
    typeof objective.parent[0] === "object" &&
    objective.parent[0]?.color
  ) {
    return objective.parent[0].color;
  }
  return undefined;
}

function containsObjective(
  objectives: IObjectiveThumb[],
  target: IObjective | IObjectiveThumb
): boolean {
  return objectives.some(
    (objective) =>
      isSameResource(objective, target) ||
      containsObjective(objective.children ?? [], target)
  );
}

/**
 * Moves an objective under `parent`, or to the top level without one. The move
 * is saved as one ordered batch in the account session that started it.
 * Returns `false` when the target is not allowed or that session has ended, and
 * throws when a save is refused.
 */
export async function updateObjectiveParent(
  src: IObjectiveThumb,
  parent?: IObjective | IObjectiveThumb
) {
  const account = getFocusAccountSession();
  const sourceResult = await datafn.objective.query({
    select: ["id", "parentId", "children.**"],
    filters: {
      id: src.id.toString()
    },
    metadata: {
      includeTrashed: true,
      includeArchived: true,
      includeAncestorInactive: true
    },
    limit: 1
  });
  if (account !== getFocusAccountSession()) return false;
  const source = sourceResult.data[0] as IObjective | undefined;
  const subObjectives: IObjectiveThumb[] = source?.children ?? [];
  if (parent && isSameResource(parent, src)) return false;
  if (parent && containsObjective(subObjectives, parent)) return false;
  const parentId = parent?.id?.toString();
  const sourceParentId = source?.parentId?.toString();
  const children = [src.id.toString()];
  let sortOrder = 0;
  if (parentId) {
    const parentResult = (await datafn.objective.select(parentId, {
      select: ["id", "children.*"],
      metadata: {
        includeTrashed: true,
        includeArchived: true,
        includeAncestorInactive: true
      }
    })) as IObjective | undefined;
    if (account !== getFocusAccountSession()) return false;
    sortOrder =
      parentResult?.children?.find(resourceInList(src))?.sortOrder ??
      parentResult?.children?.length ??
      0;
  }
  assertDatafnMutationSucceeded(await datafn.objective.mutate([
    ...(sourceParentId && sourceParentId !== parentId
      ? [{ operation: "unrelate", id: sourceParentId, relations: { children } }]
      : []),
    ...(parentId
      ? [{ operation: "relate", id: parentId, relations: { children } }]
      : []),
    {
      operation: "merge",
      id: src.id.toString(),
      record: {
        id: src.id.toString(),
        sortOrder
      }
    }
  ]));
  return account === getFocusAccountSession();
}
