import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyLegacyGrantIdentities, type DatafnServer } from "@datafn/server";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import {
  insertDatafnTestTag,
  listDatafnTestTags,
  startDatafnStorageServer,
  type DatafnStorageContext
} from "../testing/datafn-storage.js";

const owner = "user:test-owner";
const otherOwner = "user:test-other-owner";
const recipient = "user:test-recipient";
const legacyTag = "linkTag:test-legacy";
const newTag = "linkTag:test-new";
const grants = "__datafn_permissions_global";

describe("Nucleum DataFn storage", () => {
  let db: ReturnType<typeof memoryAdapter>;
  let server: DatafnServer<DatafnStorageContext>;

  beforeEach(async () => {
    db = memoryAdapter({ debug: false });
    server = await startDatafnStorageServer(db);
    expect(await insertDatafnTestTag(server.executor, owner, legacyTag, "A legacy tag"))
      .toMatchObject({ ok: true });
    expect(await insertDatafnTestTag(server.executor, otherOwner, newTag, "Z new tag"))
      .toMatchObject({ ok: true });
  });

  afterEach(async () => {
    await server?.close();
  });

  it("erases one namespace's records and change log and can be retried", async () => {
    const changes = (namespace: string) => db.internal.findMany(
      "__datafn_changes", [{ field: "namespace", op: "eq", value: namespace }]
    );
    expect(await changes(owner)).toHaveLength(1);
    const otherChanges = await changes(otherOwner);
    expect(otherChanges).toHaveLength(1);

    await expect(server.eraseNamespace(owner, { tombstones: false })).resolves.toMatchObject({
      deleted: { linkTag: 1, __datafn_changes: 1 },
      pendingPlanParts: 0
    });
    expect(await listDatafnTestTags(server.executor, owner)).toEqual([]);
    expect(await changes(owner)).toEqual([]);
    expect(await listDatafnTestTags(server.executor, otherOwner)).toEqual([newTag]);
    expect(await changes(otherOwner)).toEqual(otherChanges);
    await expect(server.eraseNamespace(owner, { tombstones: false })).resolves.toMatchObject({
      total: 0
    });
  });

  it("stores an incarnation for new grants and preserves legacy recipient order after classification", async () => {
    expect(await server.executor.mutate({
      resource: "linkTag",
      version: 1,
      operation: "share",
      id: newTag,
      clientId: "test-storage-client",
      mutationId: "test-share-new-tag",
      shareWith: { principalId: recipient, level: "viewer" }
    }, { namespace: otherOwner })).toMatchObject({ ok: true });
    const readGrants = (namespace: string) => db.findMany({
      model: grants,
      where: [{ field: "__ns", operator: "eq", value: namespace }],
      namespace
    });
    expect(await readGrants(otherOwner)).toEqual([
      expect.objectContaining({ grantIncarnation: expect.stringMatching(/.+/) })
    ]);

    const listShared = () => listDatafnTestTags(server.executor, recipient, [owner, otherOwner]);
    expect(await listShared()).toEqual([newTag]);

    const legacyId = `linkTag:${owner}:${legacyTag}:${recipient}`;
    await db.create({
      model: grants,
      namespace: owner,
      data: {
        id: legacyId,
        __ns: owner,
        resourceType: "linkTag",
        resourceNs: owner,
        resourceId: legacyTag,
        principalId: recipient,
        level: "viewer",
        grantKind: "record",
        sourceRef: null,
        grantedBy: owner,
        grantedAt: 1,
        revokedAt: null
      }
    });
    expect(await listShared()).toEqual([legacyTag, newTag]);

    await expect(classifyLegacyGrantIdentities(db, {
      namespace: owner,
      regionField: false,
      verifyRecipients: async () => [{ namespace: recipient, principalId: recipient }]
    })).resolves.toEqual([
      { id: legacyId, storagePartition: owner, outcome: "written", status: "qualified" }
    ]);
    expect(await readGrants(owner)).toEqual([
      expect.objectContaining({
        id: legacyId,
        grantIdentity: expect.stringMatching(/.+/),
        grantIncarnation: expect.stringMatching(/.+/)
      })
    ]);
    expect(await listShared()).toEqual([legacyTag, newTag]);
  });
});
