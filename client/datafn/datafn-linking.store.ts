import { Resource } from "@nucleum/datafn/resource.enum";
import { determineResourceType } from "@nucleum/datafn/resource.utils";
import {
  datafn,
  datafnRuntime,
  type NucleumDatafnRuntime
} from "@nucleum/datafn/datafn.store";
import {
  getCachedDatafnE2eeProvider,
  getLocalDatafnE2eeSettings
} from "@nucleum/datafn/datafnE2ee.store";
import { createRemoteDatafnClient } from "@nucleum/datafn/encryption-settings";
import { createNucleumDatafnHttpOptions } from "@nucleum/datafn/remote-transport";
import { getDapId } from "@nucleum/persistence/device-id";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { get } from "svelte/store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";

type DatafnRelationSource = {
  id: string;
  resource: Resource;
};

const localLocks = new Map<string, Promise<unknown>>();

/**
 * Runs `task` while no other task of the account holds the lock `name`, in any
 * tab when the browser supports Web Locks, and in this tab otherwise.
 */
export async function withAccountLock<T>(name: string, task: () => Promise<T>): Promise<T> {
  const key = `${name}:${datafn.currentNamespace() ?? ""}`;
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (locks?.request) return await locks.request(key, task);
  const pending = localLocks.get(key);
  const run = pending ? pending.then(task) : task();
  const tail = run.catch(() => undefined);
  localLocks.set(key, tail);
  try {
    return await run;
  } finally {
    if (localLocks.get(key) === tail) localLocks.delete(key);
  }
}

/**
 * Reads one space, decrypted, as the server has it now. The offline copy and
 * its cursors stay as they are, so no other record is replaced and no change
 * still to be pulled is passed over. An encrypted account cannot query the
 * server, so its spaces are read as a snapshot that is not stored.
 */
export async function readServerSpace(runtime: NucleumDatafnRuntime, id: string) {
  const { namespace, remoteUrl } = runtime;
  if (!remoteUrl) throw new Error("The account has no server connection");
  const clientId = (await getDapId()) ?? "unknown";
  const provider = runtime.e2eeKeyRef
    ? await getCachedDatafnE2eeProvider(await getLocalDatafnE2eeSettings(namespace))
    : null;
  if (runtime.e2eeKeyRef && !provider) throw new Error("The account is locked");
  const client = createRemoteDatafnClient({
    clientId,
    namespace,
    remoteUrl,
    http: await createNucleumDatafnHttpOptions({ account: namespace }),
    e2ee: provider ? { enabled: true, provider } : undefined
  });
  try {
    if (!provider) {
      return await client.space.select(id, {
        metadata: { includeTrashed: true, includeArchived: true }
      });
    }
    const snapshot = await client.sync.clone({
      clientId,
      tables: [Resource.space]
    }) as { data?: { space?: Record<string, unknown>[] } };
    return snapshot.data?.space?.find((space) => space.id === id);
  } finally {
    await client.destroy();
  }
}

/**
 * Pulls changes the server had when this was called. DataFn skips a pull
 * while another one runs, and that one may have been answered earlier, so this
 * repeats until a pull it started itself has been applied.
 */
export async function pullLatestDatafn(runtime: NucleumDatafnRuntime) {
  if (runtime.mode !== "sync") return;
  const deadline = Date.now() + 2500;
  while (get(datafnRuntime) === runtime) {
    let hasStarted = false;
    let hasFailed = false;
    const unsubscribe = datafn.subscribe((event) => {
      if ((event.context as { phase?: string } | undefined)?.phase !== "pull") return;
      if (event.type === "sync_started") hasStarted = true;
      if (event.type === "sync_failed") hasFailed = true;
    });
    try {
      const pull = datafn.sync.pullNow();
      const isOwnPull = hasStarted;
      await pull;
      if (isOwnPull && !hasFailed) return;
    } finally {
      unsubscribe();
    }
    if (Date.now() >= deadline) throw new Error("The latest changes could not be pulled");
    await new Promise((resolve) => setTimeout(resolve, 100));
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
