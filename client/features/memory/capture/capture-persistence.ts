import { Resource } from "@nucleum/datafn/resource.enum";
import { LinkType } from "@nucleum/datafn/link.type";
import { type INodeCapture } from "@nucleum/features/memory/node/node.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { generateResourceId } from "@nucleum/datafn/id.utils";
import { logger } from "@nucleum/client/runtime/logging/logger";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { type ICollectionItemPropertyValue } from "@nucleum/features/collections/collection.type";
import { determineResourceType, resourceAction } from "@nucleum/datafn/resource.utils";
import account from "@nucleum/client/runtime/account/account.store";
import context from "@nucleum/client/runtime/context.store";
import { datafn } from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
import { resolveLocation } from "./capture-location";

type CaptureRelationMutation = {
  operation: "relate";
  id: IRecordId;
  relations: Record<string, unknown>;
  context?: string;
};

function isRecordLinkResource(resource: Resource) {
  return (
    resource === Resource.node ||
    resource === Resource.objective ||
    resource === Resource.task ||
    resource === Resource.event
  );
}

function isCollectionItemResource(resource: Resource) {
  return resource === Resource.node || resource === Resource.objective;
}

/** Persists captured links through the owning DataFn relations. */
export async function persistContentLinks(links: any[] = []) {
  return Promise.all(
    links.map((link) => {
      const fromResource = determineResourceType(link.in);
      const toResource = determineResourceType(link.out);
      if (
        toResource === Resource.collection &&
        isCollectionItemResource(fromResource)
      ) {
        return datafn.table(fromResource).mutate({
          operation: "relate",
          id: link.in.toString(),
          relations: {
            collections: [
              {
                $ref: link.out.toString(),
                fromResource: fromResource.toString(),
                location: link.location
              }
            ]
          }
        } as any);
      }
      if (
        fromResource === Resource.collection &&
        isCollectionItemResource(toResource)
      ) {
        return datafn.collection.mutate({
          operation: "relate",
          id: link.in.toString(),
          relations: {
            items: [
              {
                $ref: link.out.toString(),
                fromResource: toResource.toString(),
                location: link.location
              }
            ]
          }
        } as any);
      }
      if (
        !isRecordLinkResource(fromResource) ||
        !isRecordLinkResource(toResource)
      ) {
        logger.warn({
          at: "CaptureStore.persistContentLinks.unsupportedRelation",
          from: link.in,
          out: link.out,
          fromResource,
          toResource
        });
        return undefined;
      }
      return datafn.table(fromResource).mutate({
        operation: "relate",
        id: link.in.toString(),
        relations: {
          links: [
            {
              $ref: link.out.toString(),
              fromResource: fromResource.toString(),
              toResource: toResource.toString(),
              linkType: link.linkType ?? LinkType.DIRECT,
              location: link.location,
              tags: link.tags
            }
          ]
        }
      } as any);
    })
  );
}

/** Takes back a link of a captured node that {@link persistContentLinks} wrote. */
export async function removeContentLink(link: {
  in: IRecordId;
  out: IRecordId;
  linkType?: LinkType;
}) {
  const isCollection = determineResourceType(link.out) === Resource.collection;
  return datafn.table(determineResourceType(link.in)).mutate({
    operation: "unrelate",
    id: link.in.toString(),
    relations: isCollection
      ? { collections: [link.out.toString()] }
      : {
          links: [
            {
              $ref: link.out.toString(),
              linkType: link.linkType ?? LinkType.DIRECT
            }
          ]
        }
  } as any);
}

/** Thrown when the store rejects or refuses captured nodes, with its answer as the cause. */
export class NoteNotStoredError extends Error {
  constructor(cause: unknown) {
    super("Captured nodes were not stored", { cause });
    this.name = "NoteNotStoredError";
  }
}

async function assertNodesStored(write: Promise<unknown>) {
  let result: unknown;
  try {
    result = await write;
  } catch (error) {
    throw new NoteNotStoredError(error);
  }
  if (!result) return;
  try {
    assertDatafnMutationSucceeded(result);
  } catch {
    throw new NoteNotStoredError(result);
  }
}

/** Removes a captured node for good, because the user gave it up while it was being inserted. */
export async function removeCapturedNode(id: IRecordId) {
  assertDatafnMutationSucceeded(
    await datafn.node.mutate({ operation: "delete", id: id.toString() })
  );
}

/**
 * Inserts captured nodes and their associated collection/property relations.
 * Throws {@link NoteNotStoredError} when the store does not take the nodes, so
 * a caller never treats them as saved.
 */
export async function insertCapturedNodes(
  input: INodeCapture<any> | INodeCapture<any>[],
  params?: { context?: string; deferRelations?: boolean }
) {
  function resolveMarkdownParentFields(mdParent: unknown) {
    if (!Array.isArray(mdParent)) return {};
    const parents = mdParent.filter(
      (parent): parent is IRecordId => typeof parent === "string"
    );
    const parent = parents[parents.length - 1];
    if (!parent) return {};
    return {
      parent,
      parentPath: parents.join("-")
    };
  }
  const nodes = (Array.isArray(input) ? input : [input]).map((node) => ({
    metaType: "",
    contentType: NodeType.UNKNOWN,
    ...node,
    id: node.id ?? generateResourceId(Resource.node)
  }));
  const insertion = datafn.node.mutate(
    nodes.map((node) => {
      const { collections, propertyValues, ...record } =
        node as INodeCapture<any> & {
          collections?: IRecordId[];
          propertyValues?: ICollectionItemPropertyValue[];
        };
      return {
        operation: "insert",
        id: record.id,
        record: {
          ...record,
          ...resolveMarkdownParentFields(record.mdParent)
        },
        context: params?.context
      };
    })
  );
  await assertNodesStored(insertion);
  if (!params?.deferRelations) {
    await persistCapturedNodeRelations(nodes, params?.context);
  }
  return nodes.map((node) => ({
    ...node,
    updatedAt: "updatedAt" in node ? node.updatedAt : new Date()
  }));
}

/** Writes collection membership and property values for nodes already stored. */
export async function persistCapturedNodeRelations(
  nodes: {
    id: IRecordId;
    collections?: IRecordId[];
    propertyValues?: ICollectionItemPropertyValue[];
  }[],
  context?: string
) {
  const relationMutations = nodes
    .map((node): CaptureRelationMutation | undefined => {
      const relations: Record<string, unknown> = {};
      const collections = node.collections ?? [];
      const propertyValues = node.propertyValues ?? [];
      if (collections.length > 0) {
        relations.collections = collections.map((id) => ({
          $ref: id.toString(),
          fromResource: Resource.node
        }));
      }
      if (propertyValues.length > 0) {
        relations.propertyValues = propertyValues.map((property) => ({
          $ref: property.id.toString(),
          fromResource: Resource.node,
          collectionId: property.collectionId,
          value: property.value
        }));
      }
      if (Object.keys(relations).length === 0) return undefined;
      return {
        operation: "relate",
        id: node.id,
        relations,
        context
      };
    })
    .filter((mutation): mutation is CaptureRelationMutation =>
      Boolean(mutation)
    );
  if (relationMutations.length > 0) {
    return datafn.node.mutate(relationMutations as any);
  }
}

/** Saves a titled note to the library without a Capture draft or collection. */
export async function saveQuickNote(label: string): Promise<IRecordId> {
  const id = generateResourceId(Resource.node);
  const { userId, dataMode } = account.get() ?? {};
  const namespace = datafn.currentNamespace();
  let accountChanged = false;
  const stopAccount = account.subscribe((current) => {
    if (current?.userId !== userId || current?.dataMode !== dataMode) {
      accountChanged = true;
    }
  });
  const stopDatafn = datafn.subscribeClient((client) => {
    if (client.currentNamespace() !== namespace) accountChanged = true;
  });
  try {
    const location = await resolveLocation();
    if (accountChanged) throw new Error("The quick note account changed");
    const [note] = await insertCapturedNodes(
      { id, label, body: "", contentType: NodeType.NODULAR_MARKDOWN, metadata: { location } },
      { context: resourceAction(Resource.node, ResourceActionType.CREATE) }
    );
    if (accountChanged) throw new Error("The quick note account changed");
    appStore.addToRecents({ record: note, type: Resource.node, timestamp: new Date() });
    return id;
  } finally {
    stopDatafn();
    stopAccount();
  }
}
