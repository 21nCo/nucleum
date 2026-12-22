import { createDatafnServer, type DatafnExecutor } from "@datafn/server";
import { nucleumDatafnSchema } from "@nucleum/schema/datafn";
import type { Adapter } from "@superfunctions/db";

/** Trusted identity supplied by storage tests when calling the executor. */
export interface DatafnStorageContext {
  namespace: string;
}

/** Starts a DataFn storage fixture whose executor takes a trusted test namespace. */
export function startDatafnStorageServer(
  database: Adapter,
  createServer = createDatafnServer<DatafnStorageContext>
) {
  return createServer({
    schema: nucleumDatafnSchema,
    database,
    authorize: () => true,
    namespaceProvider: {
      getNamespace: ({ namespace }) => namespace,
      getActorId: ({ namespace }) => namespace
    }
  });
}

/** Writes a shareable record through the normal DataFn mutation handler. */
export function insertDatafnTestTag(
  executor: DatafnExecutor<DatafnStorageContext>,
  namespace: string,
  id: string,
  label: string
) {
  return executor.mutate<{ ok: boolean }>({
    resource: "linkTag",
    version: 1,
    operation: "insert",
    id,
    clientId: "test-storage-client",
    mutationId: id,
    record: { label }
  }, { namespace });
}

/** Lists the fixture's tags in label order, using the recipient feed when requested. */
export async function listDatafnTestTags(
  executor: DatafnExecutor<DatafnStorageContext>,
  namespace: string,
  sharedFrom?: string[]
) {
  const result = await executor.query<{ data: { id: string }[] }>({
    resource: "linkTag",
    version: 1,
    select: ["id", "label"],
    sort: ["label"],
    ...(sharedFrom && {
      metadata: { accessMode: "sharedWithMe", namespaceFilter: sharedFrom }
    })
  }, { namespace });
  return result.data.map(({ id }) => id);
}
