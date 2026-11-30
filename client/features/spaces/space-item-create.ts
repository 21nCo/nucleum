import { datafn } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { createTypedCollection } from "@nucleum/features/collections/collection.utils";
import {
  ObjectiveStatus,
  ObjectiveType
} from "@nucleum/features/focus/goals/goal.type";
import { insertSpace } from "@nucleum/features/spaces/space.store";

/** Record types a space can create inline, in the order the picker offers them. */
export const SPACE_CREATABLE_RESOURCES = [
  Resource.node,
  Resource.objective,
  Resource.collection,
  Resource.space
] as const;

/** What the picker calls a new record of each type. */
export function resolveCreateLabel(resource: Resource) {
  switch (resource) {
    case Resource.node:
      return "node";
    case Resource.objective:
      return "objective";
    case Resource.collection:
      return "collection";
    case Resource.space:
      return "space";
    default:
      return resource;
  }
}

/**
 * Creates a record of `resource` named `label`, to add to a space right away,
 * and returns its id. Throws when saving fails, and returns undefined for a
 * type a space cannot create.
 */
export async function createSpaceItemRecord(
  resource: Resource,
  label: string
): Promise<string | undefined> {
  switch (resource) {
    case Resource.node: {
      const id = generateResourceId(Resource.node);
      assertDatafnMutationSucceeded(
        await datafn.node.mutate({
          operation: "insert",
          id,
          record: {
            id,
            label,
            contentType: NodeType.NODULAR_MARKDOWN,
            body: ""
          }
        })
      );
      return id.toString();
    }
    case Resource.objective: {
      const id = generateResourceId(Resource.objective);
      assertDatafnMutationSucceeded(
        await datafn.objective.mutate({
          operation: "insert",
          id: id.toString(),
          record: {
            id,
            label,
            type: ObjectiveType.INDEFINITE,
            status: ObjectiveStatus.NOT_STARTED,
            isPinnedForQuickFocus: false
          }
        })
      );
      return id.toString();
    }
    case Resource.collection: {
      const collection = await createTypedCollection(label, Resource.node);
      return collection.id.toString();
    }
    case Resource.space:
      return insertSpace({ label });
    default:
      return undefined;
  }
}
