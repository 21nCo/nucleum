import assert from "node:assert/strict";
import { getSchema } from "@filefn/server";
import { wrapWithSchema } from "@superfunctions/db";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import type { StorageAdapter } from "@superfunctions/storage";
import type { AuthFnSession } from "authfn";
import { Hono } from "hono";
import { expect, it } from "vitest";
import { createAccountTestHarness } from "../testing/harness.js";
import { registerAccountFileRoutes } from "./routes.js";
import {
  createAccountFileFn,
  createAccountFileSessionResolver
} from "./server.js";

const authority = "http://account.test";
const namespace = "filefn";

/** Stores the proxy part and stitched object bytes for the lifetime of the test. */
function createProxyStorage(): StorageAdapter {
  const objects = new Map<string, Blob>();
  function read(key: string): Blob {
    const object = objects.get(key);
    if (!object) throw new Error(`Missing test storage object: ${key}`);
    return object;
  }

  return {
    name: "test",
    capabilities: {
      signedUploadUrls: false,
      signedDownloadUrls: false,
      multipart: false,
      proxyStreamingUpload: true,
      proxyStreamingDownload: true
    },
    async statObject({ key }) {
      return { key, size: read(key).size };
    },
    async deleteObject({ key }) {
      objects.delete(key);
    },
    async openUploadStream({ key }) {
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      return new WritableStream<Uint8Array>({
        write(chunk) {
          chunks.push(Uint8Array.from(chunk));
        },
        close() {
          objects.set(key, new Blob(chunks));
        }
      });
    },
    async openDownloadStream({ key }) {
      return read(key).stream();
    }
  };
}

async function readData<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { ok: boolean; data: T };
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.ok).toBe(true);
  return body.data;
}

it.each([
  { name: "a committed keyed upload after the first response is lost", legacyState: null },
  { name: "a keyed upload left in progress by FileFn 0.6", legacyState: "in_progress" },
  { name: "a keyed upload already completed by FileFn 0.6", legacyState: "completed" }
] as const)("replays $name with its session and only version", async ({ legacyState }) => {
  const database = memoryAdapter({ debug: false });
  const storage = createProxyStorage();
  const { app, services } = createAccountTestHarness({
    authority,
    files: { database, storage: () => storage }
  });
  const { token } = await readData<{ token: string }>(
    await app.request(`${authority}/auth/sign-up/password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "completion-replay@example.test",
        password: "test-password-A1!",
        sessionMode: "bearer"
      })
    })
  );
  const headers = { authorization: `Bearer ${token}` };
  const bytes = new TextEncoder().encode("test upload bytes");
  const idempotencyKey = "test-replay";
  const initRequest = {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", "x-idempotency-key": idempotencyKey },
    body: JSON.stringify({
      policy: "nucleus-durable-default",
      fileName: "replay.txt",
      mimeType: "text/plain",
      size: bytes.length
    })
  };
  const initUrl = `${authority}/files/upload/init`;
  const { uploadSessionId } = await readData<{ uploadSessionId: string }>(
    await app.request(initUrl, initRequest)
  );
  const sessionUrl = `${authority}/files/upload/${uploadSessionId}`;
  await readData(await app.request(`${sessionUrl}/parts/1`, {
    method: "PUT",
    headers: { ...headers, "content-length": String(bytes.length) },
    body: bytes
  }));
  const db = wrapWithSchema(database, getSchema({ namespace }));
  const sessionQuery = {
    model: "uploadSessions",
    namespace,
    where: [{ field: "uploadSessionId", operator: "eq" as const, value: uploadSessionId }]
  };
  /** A FileFn 0.6 row: the client's raw key, and none of the columns later releases add. */
  const legacySession = {
    idempotencyKey,
    admission: null,
    completionClaim: null,
    completionPublication: null
  };
  async function seedLegacySession(status: string) {
    expect(await db.findOne(sessionQuery)).toMatchObject({
      status,
      idempotencyKey: expect.stringMatching(/^idem_[0-9a-f]{64}$/)
    });
    await db.update({ ...sessionQuery, data: legacySession });
    expect(await db.findOne(sessionQuery)).toMatchObject({ status, ...legacySession });
  }
  if (legacyState === "in_progress") {
    await seedLegacySession("in_progress");
  }

  const completeRequest = { method: "POST", headers };
  const dropped = await app.request(`${sessionUrl}/complete`, completeRequest);
  expect(dropped.status).toBe(200);
  await dropped.body?.cancel();

  const committed = await db.findOne<{
    fileId: string;
    completionVersionId: string;
    status: string;
  }>(sessionQuery);
  expect(committed).toMatchObject({
    status: "completed",
    fileId: expect.any(String),
    completionVersionId: expect.any(String)
  });
  assert(committed);
  if (legacyState === "completed") {
    await seedLegacySession("completed");
    const fileQuery = {
      model: "files",
      namespace,
      where: [{ field: "fileId", operator: "eq" as const, value: committed.fileId }]
    };
    await db.update({ ...fileQuery, data: { originVersionId: null } });
    expect(await db.findOne(fileQuery)).toMatchObject({ originVersionId: null });
  }

  const restarted = new Hono();
  const fileFn = createAccountFileFn({ auth: services.auth, database, storage });
  registerAccountFileRoutes({ app: restarted, getFileFn: async () => fileFn });
  expect(await readData(await restarted.request(initUrl, initRequest))).toMatchObject({
    uploadSessionId
  });
  expect(await readData(await restarted.request(`${sessionUrl}/status`, { headers }))).toMatchObject({
    status: "completed"
  });
  expect(await readData(await restarted.request(`${sessionUrl}/complete`, completeRequest))).toEqual({
    uploadSessionId,
    fileId: committed.fileId,
    versionId: committed.completionVersionId
  });
  const versions = await db.findMany({ model: "fileVersions", namespace, where: [] });
  expect(versions).toMatchObject([{
    fileId: committed.fileId,
    versionId: committed.completionVersionId
  }]);
});

it.each(["GET", "POST"])("rejects FileFn's reserved anonymous actor on %s", async (method) => {
  const actor = { actorId: "anonymous", actorType: "user" } as const;
  const session: AuthFnSession = {
    ...actor,
    id: "test-session",
    type: "session",
    subject: actor,
    scopes: ["*"],
    methods: ["password"]
  };
  const resolveSession = createAccountFileSessionResolver({
    provider: { authenticate: async () => session },
    authorizeMutation: async () => session
  });
  await expect(resolveSession(new Request(authority, { method }))).resolves.toBeNull();
});
