import type { AuthFnSession } from "authfn";
import type { Adapter } from "@superfunctions/db";
import {
  createFileDeletionEvents,
  type FileDeletionCascade,
  type FileDeletionEvents
} from "../datafn/file-deletions.js";
import { createSyncServer, type SyncServer } from "../datafn/server.js";

/** Obviously fake seal secret for commit event tests. */
export const TEST_COMMIT_EVENT_SECRET = "test-only-commit-event-secret-0000000";

const COMMIT_EVENTS_TABLE = "__datafn_commit_events";
const FULL_ACCESS = ["nucleum:read", "nucleum:write"];

/** A user session for `actorId`, holding every app scope unless `scopes` narrows it. */
export function fileTestSession(actorId: string, scopes = FULL_ACCESS): AuthFnSession {
  return { actorId, actorType: "user", scopes } as unknown as AuthFnSession;
}

/** Starts the sync server with the commit event producer and a trusted test identity in headers. */
export function startFileDeletionServer(
  database: Adapter,
  fileDeletions?: FileDeletionCascade,
  fileDeletionEvents: FileDeletionEvents = createFileDeletionEvents([TEST_COMMIT_EVENT_SECRET])
): Promise<SyncServer> {
  const authenticate = (request: Request) =>
    Promise.resolve({
      ...fileTestSession(
        request.headers.get("x-test-actor") ?? "",
        request.headers.get("x-test-scopes")?.split(" ")
      ),
      ...(request.headers.has("x-test-api-key") && { type: "api-key" })
    } as AuthFnSession);
  return createSyncServer({
    auth: { authenticate, authorizeMutation: authenticate },
    database,
    rateLimit: false,
    regionId: "test",
    fileDeletions,
    fileDeletionEvents
  });
}

/** Builds `file` mutations of one client, each with a fresh mutation id. */
export function createFileMutations(client: string) {
  let sequence = 0;
  return (operation: string, id: string, record?: Record<string, unknown>) => {
    sequence += 1;
    return {
      resource: "file",
      version: 1,
      operation,
      id,
      ...(record && { record }),
      clientId: `${client}-test`,
      mutationId: `${client}-${sequence}`
    };
  };
}

/** One `file` mutation with a fresh mutation id. */
export const fileTestMutation = createFileMutations("file-deletion-events");

/** Fields of a `file` record that references the FileFn file `fileId`. */
export function fileTestRecord(fileId: string, name = "test.png") {
  return { label: name, name, type: "image/png", size: 4, fileId };
}

/** An insert of a `file` record that references the FileFn file `fileId`. */
export function insertTestFile(id: string, fileId: string) {
  return fileTestMutation("insert", id, fileTestRecord(fileId));
}

/** Posts `body` to a DataFn route of `server` as `actorId`; an `x-test-api-key` header makes it an API-key session. */
export function postAs(
  server: SyncServer,
  actorId: string,
  route: "push" | "mutation" | "transact",
  body: unknown,
  scopes?: string[],
  headers?: Record<string, string>
): Promise<Response> {
  return server.router.handle(new Request(`http://account.test/datafn/${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-test-actor": actorId,
      ...(scopes && { "x-test-scopes": scopes.join(" ") }),
      ...headers
    },
    body: JSON.stringify(body)
  }));
}

/** The stored commit events, oldest first, with their payload parsed. */
export async function storedFileEvents(database: Adapter) {
  await database.internal.ensureTable(COMMIT_EVENTS_TABLE, [{ name: "id", type: "text", primaryKey: true }]);
  const rows = await database.internal.findMany(COMMIT_EVENTS_TABLE, []);
  return rows
    .map((row) => ({
      id: String(row.id),
      type: row.type,
      namespace: row.namespace,
      recordId: row.record_id,
      state: row.state,
      createdAt: String(row.created_at),
      payload: JSON.parse(String(row.payload)) as unknown
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
