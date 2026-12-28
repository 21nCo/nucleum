import { Resource } from "@nucleum/datafn/resource.enum";
import { determineResourceType } from "@nucleum/datafn/resource.utils";
import {
  datafn,
  datafnRuntime,
  type NucleumDatafnRuntime
} from "@nucleum/datafn/datafn.store";
import { getDapId } from "@nucleum/persistence/device-id";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { get } from "svelte/store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";

type DatafnRelationSource = {
  id: string;
  resource: Resource;
};

/**
 * Refreshes saved space timestamps after the caller settles pending space edits.
 * A normal pull may have skipped the server versions of this device's own saves.
 */
export async function refreshDatafnSpacesForMove(
  runtime: NucleumDatafnRuntime,
  targetId: string
) {
  const clientId = (await getDapId()) ?? "unknown";
  if (
    get(datafnRuntime) !== runtime ||
    datafn.currentNamespace() !== runtime.namespace
  ) {
    throw new Error("The active account changed during the move");
  }
  const snapshot = await datafn.sync.clone({
    clientId,
    tables: [Resource.space]
  }) as { ok: boolean; data?: { space?: { id: string }[] } };
  if (!snapshot.ok || !snapshot.data?.space?.some((space) => space.id === targetId)) {
    throw new Error("The space is no longer available");
  }
}

function isCollectionItemResource(resource: Resource) {
  return resource === Resource.node || resource === Resource.objective;
}

function isLinkableResource(resource: Resource) {
  return (
    resource === Resource.node ||
    resource === Resource.objective ||
    resource === Resource.task ||
    resource === Resource.event
  );
}

function assertRelationSelection(
  targetResource: Resource,
  sources: DatafnRelationSource[]
) {
  if (targetResource === Resource.collection) {
    if (sources.some((source) => !isCollectionItemResource(source.resource))) {
      throw new Error(
        "The selection contains records that cannot be collected"
      );
    }
    return;
  }
  if (
    !isLinkableResource(targetResource) ||
    sources.some((source) => !isLinkableResource(source.resource))
  ) {
    throw new Error("The selection contains records that cannot be linked");
  }
}

/** Builds a DataFn relation write for a batch or an atomic transaction. */
export function resolveRelationMutation(input: {
  source: DatafnRelationSource;
  targetId: string;
  targetResource: Resource;
  context?: unknown;
}) {
  return {
    resource: input.source.resource.toString(),
    version: 1,
    operation: "relate",
    id: input.source.id,
    relations:
      input.targetResource === Resource.collection
        ? {
            collections: [
              {
                $ref: input.targetId,
                fromResource: input.source.resource.toString()
              }
            ]
          }
        : {
            links: [
              {
                $ref: input.targetId,
                fromResource: input.source.resource.toString(),
                toResource: input.targetResource.toString()
              }
            ]
          },
    context: input.context
  };
}

async function resolvePendingRelationSources(input: {
  sources: DatafnRelationSource[];
  targetId: string;
  relationName: string;
}) {
  const pendingSources: DatafnRelationSource[] = [];
  for (const source of input.sources) {
    if (
      !(await hasDatafnRelation(source, input.relationName, input.targetId))
    ) {
      pendingSources.push(source);
    }
  }
  return pendingSources;
}

/** Reads a relation through the active DataFn runtime. Query errors propagate. */
export async function hasDatafnRelation(
  source: DatafnRelationSource,
  relation: string,
  targetId: string
) {
  const result = await datafn
    .table(source.resource)
    .relation(relation)
    .query(source.id, { select: ["id"] });
  return result.data.some((record) => record.id === targetId);
}

async function applyLocalRelationBatchWithRollback(
  mutations: ReturnType<typeof resolveRelationMutation>[]
) {
  const appliedMutations: ReturnType<typeof resolveRelationMutation>[] = [];
  try {
    for (const mutation of mutations) {
      const result = await datafn.mutate(mutation);
      assertDatafnMutationSucceeded(result);
      appliedMutations.push(mutation);
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const mutation of appliedMutations.reverse()) {
      try {
        const result = await datafn.mutate({
          ...mutation,
          operation: "unrelate"
        });
        assertDatafnMutationSucceeded(result);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        "DataFn relation mutation rollback failed"
      );
    }
    throw error;
  }
}

export async function relateDatafnRecords(input: {
  sourceIds: IRecordId[];
  targetId: IRecordId;
  context?: unknown;
}) {
  if (input.sourceIds.length === 0) {
    throw new Error("Select at least one record to link");
  }
  const targetResource = determineResourceType(input.targetId);
  const sources = input.sourceIds.map((sourceId) => ({
    id: sourceId.toString(),
    resource: determineResourceType(sourceId)
  }));
  assertRelationSelection(targetResource, sources);

  const relationName =
    targetResource === Resource.collection ? "collections" : "links";
  const targetId = input.targetId.toString();
  const pendingSources = await resolvePendingRelationSources({
    sources,
    targetId,
    relationName
  });
  if (pendingSources.length > 0) {
    const mutations = pendingSources.map((source) =>
      resolveRelationMutation({
        source,
        targetId,
        targetResource,
        context: input.context
      })
    );
    const runtime = get(datafnRuntime);
    if (!runtime) throw new Error("DataFn runtime is not initialized");
    if (runtime.mode === "local-only") {
      await applyLocalRelationBatchWithRollback(mutations);
    } else {
      const result = await datafn.transact({
        atomic: true,
        steps: mutations.map((mutation) => ({ mutation }))
      });
      assertDatafnMutationSucceeded(result);
    }
  }
  return pendingSources.length;
}

/** Adds one membership through the current DataFn runtime. */
export async function addDatafnRecordToCollection(input: {
  sourceId: IRecordId;
  collectionId: IRecordId;
  context?: unknown;
}) {
  return relateDatafnRecords({
    sourceIds: [input.sourceId],
    targetId: input.collectionId,
    context: input.context
  });
}
