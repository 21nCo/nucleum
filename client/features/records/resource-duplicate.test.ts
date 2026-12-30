import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { IndexedDbStorageAdapter, MemoryStorageAdapter } from "@datafn/client";
import { nucleumDatafnSchema } from "@nucleum/schema";
import type { IContextMenu } from "@21n/ui/elements/contextMenu/context-menu.type";
import { stripResourceMentions } from "@21n/ui/elements/markdown/markdown.utils";
import { Product } from "@nucleum/client/config/product.type";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import {
  datafn,
  datafnRuntime,
  destroyNucleumDatafn,
  initializeNucleumDatafn
} from "@nucleum/datafn/datafn.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { resolveCollectionContextMenu } from "@nucleum/features/collections/collection.store";
import type { ICollection } from "@nucleum/features/collections/collection.type";
import { resolveObjectiveContextMenu } from "@nucleum/features/focus/goals/goal.store";
import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
import { resolveNodeContextMenu } from "@nucleum/features/memory/node/node.store";
import type { INode } from "@nucleum/features/memory/node/node.type";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
import { toasts } from "@nucleum/shared-state/notifications/notification.store";
import { connectDatafnRemote } from "../../../tests/fixtures/datafn-remote";
import { startMemorySyncServer } from "../../../services/account/src/testing/memory-sync-server";
import { createCopyEditDraft, ResourceActions, subscribeToDirectCopyCommits, writeResourceCopy } from "./resource.actions";

vi.mock("@nucleum/client/runtime/embed/embed.utils", async (original) => ({
  ...await original<typeof import("@nucleum/client/runtime/embed/embed.utils")>(),
  postMessageToParent: vi.fn()
}));

vi.hoisted(() => {
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
});

const note = {
  id: "node:test-note",
  label: "Draft",
  contentType: NodeType.NODULAR_MARKDOWN,
  body: "",
  mdChildOrder: ["node:test-heading", "node:test-trashed"],
  metaType: "CALENDAR_NOTES",
  date: new Date("2026-12-01T00:00:00Z"),
  isStarred: true,
  isLocked: true,
  isArchived: true,
  notes: "A side note",
  cover: "file:test-image",
  config: { readingWidth: "full" }
};
const objective = {
  id: "objective:test-child",
  label: "Child",
  parentId: "objective:test-parent",
  parentPath: "objective:test-parent",
  type: "DEFINITE",
  status: "IN_PROGRESS",
  description: {
    blocks: [
      {
        id: "node:test-description",
        contentType: NodeType.SIMPLE_TEXT,
        body: "Start here with [Plan](resource=node:test-plan)"
      }
    ]
  },
  startDate: new Date("2026-12-01T00:00:00Z"),
  endDate: new Date("2026-12-05T00:00:00Z"),
  spanScale: "day",
  color: 3,
  subObjectivesLayout: "LIST",
  isStarred: true,
  isPinnedForQuickFocus: true
};
const collection = "collection:test-notes";
const property = "property:test-mood";
const sourceRelations = {
  collections: [{ $ref: collection }],
  propertyValues: [{ $ref: property, collectionId: collection, value: "calm" }]
};

function duplicateAction(menu: IContextMenu) {
  return menu
    .flatMap(({ items }) => items ?? [])
    .find(({ value }) => value === "duplicate");
}

function noteAction(point = ResourceAccessPoint.SELF) {
  return duplicateAction(resolveNodeContextMenu(note as INode, point));
}

async function seedNote() {
  assertDatafnMutationSucceeded(
    await datafn.node.mutate([
      { operation: "insert", id: note.id, record: note },
      {
        operation: "insert",
        id: "node:test-heading",
        record: {
          contentType: NodeType.HEADING1,
          body: "Heading",
          parent: note.id,
          mdParent: [note.id],
          mdChildOrder: ["node:test-list", "node:test-embed"]
        }
      },
      {
        operation: "insert",
        id: "node:test-list",
        record: {
          contentType: NodeType.LIST,
          body: { text: "Nested list", indent: 1 },
          parent: "node:test-heading"
        }
      },
      {
        operation: "insert",
        id: "node:test-embed",
        record: {
          contentType: NodeType.NODE_AS_EMBED,
          body: { id: "node:test-image" },
          parent: "node:test-heading"
        }
      },
      {
        operation: "insert",
        id: "node:test-trashed",
        record: {
          contentType: NodeType.SIMPLE_TEXT,
          body: "Trashed",
          parent: note.id
        }
      },
      { operation: "trash", id: "node:test-trashed" },
      {
        operation: "insert",
        id: "node:test-image",
        record: { contentType: NodeType.IMAGE }
      }
    ])
  );
  assertDatafnMutationSucceeded(
    await datafn.collection.mutate({
      operation: "insert",
      id: collection,
      record: { label: "Notes", type: "DEFAULT", resource: "node" }
    })
  );
  assertDatafnMutationSucceeded(
    await datafn.property.mutate({
      operation: "insert",
      id: property,
      record: { label: "Mood", type: "text" }
    })
  );
  assertDatafnMutationSucceeded(
    await datafn.node.mutate({
      operation: "relate",
      id: note.id,
      relations: sourceRelations
    })
  );
}

const copyFields = [
  "*",
  "collections",
  "propertyValues.*#",
  "links",
  "backlinks"
];
const noteMetadata = {
  includeTrashed: true,
  includeArchived: true,
  includeAncestorInactive: true
};

describe("Duplicate resource", () => {
  it("removes only the target when the mention ends at a fallback bracket", () => {
    expect(stripResourceMentions("[draft] see [Happy :] day](resource=node:test-plan)"))
      .toBe("[draft] see [Happy :] day]");
  });

  it("preserves literal text and brackets across short combinations around a mention", () => {
    const tokens = ["[", "]", "(", ")", " word ", "[draft]"];
    const prefixes = [""];
    let previous = [""];
    for (let length = 1; length <= 4; length += 1) {
      previous = previous.flatMap((prefix) => tokens.map((token) => prefix + token));
      prefixes.push(...previous);
    }
    for (const prefix of prefixes) {
      for (const label of ["Plan", "Happy :] day", "Plan [old]", "Happy :]"]) {
        const bracketed = `${prefix}[${label}]`;
        const target = "(resource=node:test-plan)";
        const text = bracketed + target + " then (details) [end]";
        const allowed = [bracketed];
        const openings: number[] = [];
        for (const [index, char] of [...bracketed].entries()) {
          if (char === "[") openings.push(index);
          if (char === "]") {
            const opening = openings.pop();
            if (opening !== undefined && /^\]*$/.test(bracketed.slice(index + 1))) {
              allowed.push(bracketed.slice(0, opening) + bracketed.slice(opening + 1, -1));
            }
          }
        }
        expect(allowed.map((value) => value + " then (details) [end]"), text)
          .toContain(stripResourceMentions(text));
      }
    }
  });

  it.each([ResourceAccessPoint.SELF, ResourceAccessPoint.LIBRARY])(
    "offers Duplicate in the %s menu",
    (point) => {
      expect(noteAction(point)?.label).toBe("Duplicate");
      expect(
        duplicateAction(
          resolveObjectiveContextMenu(objective as IObjectiveThumb, point)
        )?.label
      ).toBe("Duplicate");
      for (const unavailable of [
        { ...note, contentType: NodeType.IMAGE },
        { ...note, trashedAt: new Date() }
      ]) {
        expect(
          duplicateAction(resolveNodeContextMenu(unavailable as INode, point))
        ).toBeUndefined();
      }
      expect(
        duplicateAction(
          resolveObjectiveContextMenu(
            {
              ...objective,
              trashedAt: new Date()
            } as IObjectiveThumb,
            point
          )
        )
      ).toBeUndefined();
      expect(
        duplicateAction(
          resolveCollectionContextMenu(
            {
              id: collection,
              label: "Notes",
              resource: "node"
            } as ICollection,
            point
          )
        )
      ).toBeUndefined();
    }
  );

  it.each([ResourceAccessPoint.NODE_LINKS, ResourceAccessPoint.DEFAULT_RIGHT_PANE_LINKS])(
    "offers Duplicate for a linked note in the %s menu",
    (point) => {
      const options = { accessPointId: "node:test-link-source" };
      expect(duplicateAction(resolveNodeContextMenu(note as INode, point, options))?.label)
        .toBe("Duplicate");
      expect(duplicateAction(resolveNodeContextMenu(
        { ...note, trashedAt: new Date() } as INode, point, options
      ))).toBeUndefined();
    }
  );

  describe("with local DataFn storage", () => {
    beforeEach(async () => {
      await initializeNucleumDatafn({
        product: Product.NUCLEUM,
        account: {
          dataMode: UserDataMode.LOCAL,
          userId: "test-resource-duplicate"
        },
        dapId: "test-resource-duplicate-device",
        env: `test-${crypto.randomUUID()}`
      });
      vi.spyOn(toasts, "success");
      vi.spyOn(toasts, "error");
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await destroyNucleumDatafn();
    });

    it("preserves note attachments and property links before target rows arrive", async () => {
        await seedNote();
        const storage = get(datafnRuntime)!.storage!;
        const file = "file:test-attachment";
        assertDatafnMutationSucceeded(await datafn.node.mutate({
          operation: "merge", id: "node:test-embed", record: { file }
        }));
        await storage.deleteRecord("property", property);
        await storage.setHydrationState("property", "hydrating");
        await storage.setHydrationState("file", "hydrating");

        await noteAction()?.callback?.();

        expect(toasts.success).toHaveBeenCalledWith("Copy created");
        const { data: [copy] } = await datafn.node.query({
          filters: { label: "Draft (copy)" }, select: ["id", "propertyValues.#"]
        });
        expect.soft(copy.propertyValues).toEqual([
          expect.objectContaining({ to: property, collectionId: collection, value: "calm" })
        ]);
        const { data: [attachment] } = await datafn.node.query({
          filters: { creationContext: copy.id, contentType: NodeType.NODE_AS_EMBED },
          select: ["id", "file"]
        });
        expect(attachment.file).toBe(file);
    });

    it.each(["target missing", "join read failed"] as const)(
      "copies objective properties only when the stored links can be read (%s)",
      async (scenario) => {
        await seedNote();
        const storage = get(datafnRuntime)!.storage!;
        assertDatafnMutationSucceeded(await datafn.objective.mutate([
          { operation: "insert", id: objective.id, record: objective },
          { operation: "relate", id: objective.id, relations: { propertyValues: sourceRelations.propertyValues } }
        ]));
        await storage.deleteRecord("property", property);
        await storage.setHydrationState("property", "hydrating");
        if (scenario === "join read failed") {
          const getJoinRows = storage.getJoinRows.bind(storage);
          vi.spyOn(storage, "getJoinRows").mockImplementation((store, id) =>
            id === objective.id && store.includes("propertyValues")
              ? Promise.reject(new Error("Test property link read failed"))
              : getJoinRows(store, id)
          );
        }
        const write = vi.spyOn(storage, "upsertRecord");

        await duplicateAction(resolveObjectiveContextMenu(
          objective as IObjectiveThumb, ResourceAccessPoint.SELF
        ))?.callback?.();

        if (scenario === "join read failed") {
          expect(toasts.error).toHaveBeenCalledWith("Couldn't duplicate this item");
          expect(toasts.success).not.toHaveBeenCalled();
          expect(write).not.toHaveBeenCalled();
        } else {
          expect(toasts.success).toHaveBeenCalledWith("Copy created");
          const { data: [copy] } = await datafn.objective.query({
            filters: { label: "Child (copy)" }, select: ["id", "propertyValues.#"]
          });
          expect(copy.propertyValues).toEqual([
            expect.objectContaining({ to: property, collectionId: collection, value: "calm" })
          ]);
        }
      }
    );

    it.each([true, false])("waits for an editor draft (save succeeds: %s)", async (succeeds) => {
      await seedNote();
      const editor = createCopyEditDraft(() => note.id, async (label: string) => {
        if (!succeeds) throw new Error("The test draft was refused");
        assertDatafnMutationSucceeded(await datafn.node.mutate({
          operation: "merge", id: note.id, record: { label }
        }));
      }, 30_000);
      editor.schedule("First edit");
      editor.schedule("Latest edit");
      await noteAction()?.callback?.();
      const { data } = await datafn.node.query({
        filters: { label: { $in: ["Draft (copy)", "Latest edit (copy)"] } }
      });
      expect(data.map(({ label }) => label)).toEqual(succeeds ? ["Latest edit (copy)"] : []);
      if (!succeeds) {
        expect(toasts.error).toHaveBeenCalledWith("Couldn't duplicate this item");
        expect(toasts.success).not.toHaveBeenCalled();
      }
    });

    it("moves the draft when its editor switches records", async () => {
      let id = note.id;
      const save = vi.fn(async (_value: string) => {});
      const editor = createCopyEditDraft(() => id, save);
      const duplicate = (sourceId: string, copy: () => Promise<unknown>) =>
        new ResourceActions({ ...note, id: sourceId } as INode).duplicate(copy)[0].callback?.();
      editor.schedule("First record's draft");
      id = "node:test-another-note";
      editor.schedule("Second record's draft");

      await duplicate(note.id, async () => expect(save).not.toHaveBeenCalled());
      const copy = vi.fn(async () => expect(save.mock.calls).toEqual([["Second record's draft"]]));
      await duplicate(id, copy);
      expect(copy).toHaveBeenCalledOnce();
      expect(toasts.success).toHaveBeenCalledTimes(2);
    });

    it("fails a copy after a refused property draft and accepts a newer save", async () => {
      const save = vi.fn(async (_value: string) => {});
      save.mockRejectedValueOnce(new Error("Test property save refused"));
      const editor = createCopyEditDraft(() => note.id, save);
      const copy = vi.fn(async () => {});
      const duplicate = new ResourceActions(note as INode).duplicate(copy)[0].callback;
      editor.schedule("Refused property value");
      await expect(editor.flush()).rejects.toThrow("Test property save refused");

      await duplicate?.();
      expect(copy).not.toHaveBeenCalled();
      expect(toasts.error).toHaveBeenCalledWith("Couldn't duplicate this item");

      editor.schedule("Newer property value");
      await duplicate?.();
      expect(copy).toHaveBeenCalledOnce();
      expect(save.mock.calls).toEqual([["Refused property value"], ["Newer property value"]]);
    });

    it.each(["sync", "local-only"] as const)(
      "flushes the same account's pending draft after changing runtime from %s",
      async (mode) => {
        await seedNote();
        const original = get(datafnRuntime)!;
        datafnRuntime.set({ ...original, mode });
        const editor = createCopyEditDraft(() => note.id, async (label: string) => {
          assertDatafnMutationSucceeded(await datafn.node.mutate({
            operation: "merge", id: note.id, record: { label }
          }));
        }, 30_000);
        editor.schedule("Typed before reconnecting");
        datafnRuntime.set({ ...original, mode: mode === "sync" ? "local-only" : "sync" });
        try {
          const copy = vi.fn(async () => (await datafn.node.select(note.id, { metadata: noteMetadata }))?.label);
          await new ResourceActions(note as INode).duplicate(copy)[0].callback?.();
          expect(await copy.mock.results[0]?.value).toBe("Typed before reconnecting");
        } finally {
          editor.cancel();
          datafnRuntime.set(original);
        }
      }
    );

    it("duplicates with a draft saved while the same account reconnects", async () => {
      await seedNote();
      const original = get(datafnRuntime)!;
      datafnRuntime.set({ ...original, mode: "sync" });
      const editor = createCopyEditDraft(() => note.id, async (label: string) => {
        datafnRuntime.set(original);
        assertDatafnMutationSucceeded(await datafn.node.mutate({
          operation: "merge", id: note.id, record: { label }
        }));
      });
      editor.schedule("Saved during reconnect");
      try {
        await noteAction()?.callback?.();
        const { data } = await datafn.node.query({ filters: { label: "Saved during reconnect (copy)" } });
        expect(data).toHaveLength(1);
      } finally {
        editor.dispose();
        datafnRuntime.set(original);
      }
    });

    it.each([
      {
        body: "First<div><b>Second</b> [Plan](resource=node:test-plan)</div>",
        expected: "First<div><b>Second</b> Plan</div>"
      },
      {
        body: "[Docs](https://example.test) and [Plan](resource=node:test-plan)",
        expected: "[Docs](https://example.test) and Plan"
      },
      {
        body: "A [draft] of [Plan](resource=node:test-plan)",
        expected: "A [draft] of Plan"
      },
      {
        body: "Draft [pending and [Plan](resource=node:test-plan)",
        expected: "Draft [pending and [Plan]"
      },
      {
        body: "Draft [pending and `[code](resource=node:test-code)` then [Plan](resource=node:test-plan)",
        expected: "Draft [pending and `[code](resource=node:test-code)` then [Plan]"
      },
      {
        body: "[pending and [Plan](resource=node:test-plan)",
        expected: "[pending and [Plan]"
      },
      {
        body: "[Release [draft](resource=node:test-release)",
        expected: "[Release [draft]"
      },
      {
        body: "See [Q4 plan [draft](resource=node:test-plan) today",
        expected: "See [Q4 plan [draft] today"
      },
      {
        body: "First<div>[Release [draft](resource=node:test-release)</div>",
        expected: "First<div>[Release [draft]</div>"
      },
      {
        body: "[Plan [old]](resource=node:test-plan) with `[code](resource=node:test-code)`",
        expected: "Plan [old] with `[code](resource=node:test-code)`"
      }
    ])("preserves markup around inline resource mentions: $body", async ({ body, expected }) => {
      await seedNote();
      const blockId = "node:test-formatted";
      assertDatafnMutationSucceeded(await datafn.node.mutate([
        { operation: "insert", id: blockId, record: {
          contentType: NodeType.SIMPLE_TEXT, body, parent: "node:test-heading"
        } },
        { operation: "merge", id: "node:test-heading", record: { mdChildOrder: [blockId] } }
      ]));
      await noteAction()?.callback?.();
      const { data: [copy] } = await datafn.node.query({ filters: { label: "Draft (copy)" } });
      const heading = await datafn.node.select(copy.mdChildOrder![0]);
      const block = await datafn.node.select(heading!.mdChildOrder![0]);
      expect(block?.body).toBe(expected);
      expect((await datafn.node.select(blockId, { metadata: noteMetadata }))?.body).toBe(body);
    });

    it.each([
      { id: note.id, order: ["node:test-missing"] },
      { id: "node:test-heading", order: ["node:test-missing"] },
      { id: note.id, order: [] }
    ])("refuses an incomplete note ($id, $order)", async ({ id, order }) => {
      await seedNote();
      assertDatafnMutationSucceeded(await datafn.node.mutate({
        operation: "merge", id, record: { mdChildOrder: order }
      }));
      if (order.length === 0) {
        assertDatafnMutationSucceeded(await datafn.node.mutate({
          operation: "merge", id: "node:test-heading", record: { creationContext: note.id }
        }));
      }
      await noteAction()?.callback?.();
      expect(toasts.error).toHaveBeenCalledWith("Couldn't duplicate this item");
      expect(toasts.success).not.toHaveBeenCalled();
      const { data } = await datafn.node.query({ filters: { label: "Draft (copy)" } });
      expect(data).toEqual([]);
    });

    it("copies an ordered block tree, contents and collections with fresh record IDs", async () => {
      await seedNote();
      const pending = datafn.node.mutate({
        operation: "merge",
        id: "node:test-list",
        record: { body: { text: "Just typed", indent: 1 } },
        debounceMs: 30_000,
        debounceKey: "body"
      });
      await noteAction()?.callback?.();
      await pending;
      const {
        data: [copy]
      } = await datafn.node.query({
        filters: { label: "Draft (copy)" },
        select: copyFields
      });
      expect(toasts.success).toHaveBeenCalledWith("Copy created");
      expect(copy).toMatchObject({
        label: "Draft (copy)",
        notes: note.notes,
        cover: note.cover,
        config: note.config,
        collections: [collection],
        propertyValues: [
          expect.objectContaining({ id: property, value: "calm" })
        ]
      });
      expect(copy).not.toMatchObject({ metaType: note.metaType });
      expect(copy.isArchived).toBeFalsy();
      expect(copy.isStarred).toBeFalsy();
      expect(copy.isLocked).toBeFalsy();
      expect(copy.links).toEqual([]);
      expect(copy.backlinks).toEqual([]);
      expect(copy.mdChildOrder).toHaveLength(1);
      const [headingId] = copy.mdChildOrder ?? [];
      if (typeof headingId !== "string") throw new Error("The copied heading is missing");
      const heading = await datafn.node.select(headingId);
      expect(heading).toMatchObject({
        parent: copy.id,
        mdParent: [copy.id],
        body: "Heading"
      });
      expect(heading?.mdChildOrder).toHaveLength(2);
      const [list, embed] = await Promise.all(
        (heading?.mdChildOrder ?? []).filter((id): id is string => typeof id === "string").map((id) => datafn.node.select(id))
      );
      expect(list).toMatchObject({
        parent: heading!.id,
        mdParent: [copy.id, heading!.id],
        body: { text: "Just typed", indent: 1 }
      });
      expect(embed?.body).toEqual({ id: "node:test-image" });
      for (const id of [copy.id, heading?.id, list?.id, embed?.id])
        expect(id).not.toMatch(/^node:test-/);
    });

    it("copies a sub objective under the same parent without its descendants or pin", async () => {
      for (const record of [
        {
          id: objective.parentId,
          label: "Parent",
          type: "INDEFINITE",
          status: "NOT_STARTED"
        },
        objective,
        {
          id: "objective:test-grandchild",
          label: "Grandchild",
          type: "INDEFINITE",
          status: "NOT_STARTED",
          parentId: objective.id
        }
      ]) {
        assertDatafnMutationSucceeded(
          await datafn.objective.mutate({
            operation: "insert",
            id: record.id,
            record
          })
        );
      }
      await duplicateAction(
        resolveObjectiveContextMenu(
          objective as IObjectiveThumb,
          ResourceAccessPoint.SELF
        )
      )?.callback?.();
      const {
        data: [copy]
      } = await datafn.objective.query({
        filters: { label: "Child (copy)" },
        select: ["*", "children"]
      });
      expect(toasts.success).toHaveBeenCalledWith("Copy created");
      const {
        parentId,
        parentPath,
        type,
        status,
        description,
        color,
        spanScale,
        subObjectivesLayout
      } = objective;
      expect(copy).toMatchObject({
        parentId,
        parentPath,
        type,
        status,
        description: {
          blocks: [{
            ...description.blocks[0],
            id: expect.stringMatching(/^node:/),
            body: "Start here with Plan"
          }]
        },
        color,
        spanScale,
        subObjectivesLayout,
        children: []
      });
      expect((copy.description as typeof description).blocks[0].id)
        .not.toBe(description.blocks[0].id);
      expect(copy.startDate).toEqual(objective.startDate);
      expect(copy.endDate).toEqual(objective.endDate);
      expect(copy.isStarred).toBeFalsy();
      expect(copy.isPinnedForQuickFocus).toBeFalsy();
    });

    it.each([true, false])("cleans up after a runtime change (same account: %s)", async (sameAccount) => {
      const runtime = get(datafnRuntime);
      const storageDbName = runtime?.storageDbName;
      if (!runtime?.storage || !storageDbName) throw new Error("The local DataFn adapter did not start");
      await seedNote();
      const records = Array.from({ length: 501 }, (_, index) => ({
        id: `node:test-interrupted-copy-${index}`,
        contentType: NodeType.SIMPLE_TEXT,
        body: "Interrupted copy"
      }));
      const activeDbName = sameAccount ? storageDbName : `${storageDbName}-next-account`;
      const namespace = sameAccount ? runtime.namespace : "user:test-next-account";
      await expect(writeResourceCopy(records, [], [], async (batch) => {
        assertDatafnMutationSucceeded(await datafn.node.mutate(batch.slice(0, 2).map((record) => ({
          operation: "insert", id: record.id, record
        }))));
        expect(await runtime.storage?.getRecord("node", batch[0].id)).not.toBeNull();
        await runtime.destroy();
        const storage = IndexedDbStorageAdapter.create({
          dbName: activeDbName, schema: nucleumDatafnSchema
        });
        await datafn.switchContext({ namespace, storage });
        datafnRuntime.set({ ...runtime, namespace, storageDbName: activeDbName, storage, destroy: () => storage.close() });
        if (!sameAccount) {
          await storage.upsertRecord("node", { ...batch[0], body: "Other account's record" });
        }
      })).rejects.toThrow("The active account changed");
      const originalStorage = IndexedDbStorageAdapter.create({
        dbName: storageDbName, schema: nucleumDatafnSchema
      });
      try {
        expect(await originalStorage.getRecord("node", records[0].id)).toBeNull();
        expect(await originalStorage.getRecord("node", records[1].id)).toBeNull();
        expect(await originalStorage.getRecord("node", note.id)).toMatchObject({ label: note.label });
        if (!sameAccount) {
          expect(await get(datafnRuntime)?.storage?.getRecord("node", records[0].id))
            .toMatchObject({ body: "Other account's record" });
        }
      } finally {
        await originalStorage.close();
      }
    });

    it("retries deletions when storage closes during rollback", async () => {
      const runtime = get(datafnRuntime);
      const storage = runtime?.storage;
      const storageDbName = runtime?.storageDbName;
      if (!storage || !storageDbName) throw new Error("The local DataFn adapter did not start");
      await seedNote();
      const records = Array.from({ length: 501 }, (_, index) => ({
        id: `node:test-interrupted-copy-${index}`,
        contentType: NodeType.SIMPLE_TEXT,
        body: "Interrupted copy"
      }));
      const close = vi.spyOn(storage, "close");
      const deleteRecord = storage.deleteRecord.bind(storage);
      vi.spyOn(storage, "deleteRecord").mockImplementation(async (resource, id) => {
        if (id === records[1].id) await storage.close();
        return deleteRecord(resource, id);
      });
      const writeError = new Error("The second copy batch failed");
      await expect(writeResourceCopy(records, [], [], async (batch) => {
        if (batch[0] !== records[0]) throw writeError;
        assertDatafnMutationSucceeded(await datafn.node.mutate(batch.slice(0, 2).map((record) => ({
          operation: "insert", id: record.id, record
        }))));
      })).rejects.toBe(writeError);
      expect(close).toHaveBeenCalledOnce();
      const reopened = IndexedDbStorageAdapter.create({
        dbName: storageDbName, schema: nucleumDatafnSchema
      });
      try {
        expect(await reopened.getRecord("node", records[0].id)).toBeNull();
        expect(await reopened.getRecord("node", records[1].id)).toBeNull();
        expect(await reopened.getRecord("node", note.id)).toMatchObject({ label: note.label });
      } finally {
        await reopened.close();
      }
    });

    it.each(["block", "collection", "property"] as const)(
      "undoes partial records and joins when writing a %s fails",
      async (failure) => {
        await seedNote();
        const storage = get(datafnRuntime)?.storage;
        if (!storage) throw new Error("The local DataFn adapter did not start");
        const originalRows = (
          await datafn.node.query({
            select: copyFields,
            metadata: noteMetadata
          })
        ).data;
        const originalRecord = storage.upsertRecord.bind(storage);
        const originalJoin = storage.upsertJoinRow.bind(storage);
        const joins: { store: string; from: string }[] = [];
        const writtenIds = new Set<string>();
        vi.spyOn(storage, "upsertRecord").mockImplementation(
          async (resource, record) => {
            await originalRecord(resource, record);
            if (
              resource !== "node" ||
              String(record.id).startsWith("node:test-")
            )
              return;
            writtenIds.add(String(record.id));
            if (failure === "block" && record.contentType === NodeType.LIST)
              throw new Error("Test block write failed");
          }
        );
        vi.spyOn(storage, "upsertJoinRow").mockImplementation(
          async (store, row) => {
            await originalJoin(store, row);
            joins.push({ store, from: String(row.from) });
            if (
              (failure === "collection" && row.to === collection) ||
              (failure === "property" && row.to === property)
            ) {
              throw new Error("Test join write failed");
            }
          }
        );
        await noteAction()?.callback?.();
        expect(writtenIds.size).toBeGreaterThan(1);
        expect(toasts.error).toHaveBeenCalledWith(
          "Couldn't duplicate this item"
        );
        expect(toasts.success).not.toHaveBeenCalled();
        for (const id of writtenIds)
          expect(await storage.getRecord("node", id)).toBeFalsy();
        for (const { store, from } of joins)
          expect(await storage.getJoinRows(store, from)).toEqual([]);
        expect(
          (
            await datafn.node.query({
              select: copyFields,
              metadata: noteMetadata
            })
          ).data
        ).toEqual(originalRows);
      }
    );
  });

  describe("with direct cloud storage", () => {
    const namespace = "test-remote-copy";
    const requests: { route: string; body: any }[] = [];
    let refuse: ((route: string, body: any) => boolean) | undefined;
    let disconnect: () => Promise<void>;

    beforeEach(async () => {
      requests.length = 0;
      refuse = undefined;
      disconnect = await connectDatafnRemote(namespace, async (request) => {
        const route = new URL(request.url).pathname;
        const body = await request.json();
        requests.push({ route, body });
        if (refuse?.(route, body)) {
          return Response.json({
            ok: false,
            error: { code: "INTERNAL", message: "Test copy write refused" }
          }, { status: 500 });
        }
      });
      datafnRuntime.set({
        namespace,
        product: Product.NUCLEUM,
        mode: "sync-direct",
        storageDbName: null,
        remoteUrl: "https://datafn.test/datafn",
        bootResources: [],
        backgroundResources: [],
        destroy: disconnect
      });
      vi.spyOn(toasts, "success");
      vi.spyOn(toasts, "error");
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      datafnRuntime.set(null);
      await disconnect();
    });

    async function seedFlatNote(blockCount: number) {
      await seedNote();
      const blocks = Array.from({ length: blockCount }, (_, index) => ({
        operation: "insert",
        id: `node:test-flat-${index}`,
        record: {
          contentType: NodeType.SIMPLE_TEXT,
          body: `Paragraph ${index}`,
          parent: note.id,
          creationContext: note.id
        }
      }));
      for (let offset = 0; offset < blocks.length; offset += 500) {
        assertDatafnMutationSucceeded(await datafn.node.mutate(blocks.slice(offset, offset + 500)));
      }
      assertDatafnMutationSucceeded(await datafn.node.mutate({
        operation: "merge", id: note.id, record: { mdChildOrder: blocks.map(({ id }) => id) }
      }));
      requests.length = 0;
    }

    it("copies 100 writes, including memberships and properties, in one atomic request", async () => {
      await seedFlatNote(98);
      await noteAction()?.callback?.();
      const writes = requests.filter(({ route }) => route !== "/datafn/query");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ route: "/datafn/transact", body: { atomic: true } });
      expect(writes[0].body.steps).toHaveLength(100);
      expect(writes[0].body.steps.at(-1).mutation.operation).toBe("relate");
      const { data: [copy] } = await datafn.node.query({
        filters: { label: "Draft (copy)" }, select: copyFields
      });
      expect(copy?.mdChildOrder).toHaveLength(98);
      expect(copy?.collections).toEqual([collection]);
      expect(copy?.propertyValues).toEqual([expect.objectContaining({
        id: property,
        $relation_metadata: { collectionId: collection, value: "calm" }
      })]);
      expect(toasts.success).toHaveBeenCalledWith("Copy created");
    });

    it.each([false, true])("announces only committed direct-cloud copies: refused=%s", async (refused) => {
      await seedNote();
      refuse = (route) => refused && route === "/datafn/transact";
      const runtime = get(datafnRuntime);
      const listener = vi.fn();
      const unsubscribe = subscribeToDirectCopyCommits(listener);
      try {
        await noteAction()?.callback?.();
        const transaction = requests.find(({ route }) => route === "/datafn/transact");
        expect(listener.mock.calls).toEqual(refused ? [] : [[{
          resource: "node", runtime, id: transaction?.body.steps[0].mutation.id
        }]]);
      } finally {
        unsubscribe();
      }
    });

    it.each([collection, "file:test-image"])("pushes pending dependency %s before a synced copy", async (target) => {
      await seedNote();
      const hasAttachment = target.startsWith("file:");
      if (hasAttachment) {
        assertDatafnMutationSucceeded(await datafn.file.mutate({
          operation: "insert", id: target,
          record: { name: "Test image", type: "image/png", size: 1 }
        }));
        assertDatafnMutationSucceeded(await datafn.node.mutate({
          operation: "merge", id: "node:test-embed", record: { file: target }
        }));
      }
      const storage = new MemoryStorageAdapter();
      const pendingTarget = {
        seq: 1, clientId: namespace, mutationId: "test-dependency-insert", timestampMs: 0,
        mutation: { id: target, operation: "insert" }
      };
      const outbox = vi.spyOn(storage, "changelogList")
        .mockResolvedValueOnce([pendingTarget])
        .mockResolvedValue([]);
      refuse = (route) => route === "/datafn/transact" && outbox.mock.calls.length < 2;
      datafnRuntime.set({ ...get(datafnRuntime)!, storage, mode: "sync" });

      await noteAction()?.callback?.();

      expect(outbox).toHaveBeenCalledTimes(2);
      const transaction = requests.find(({ route }) => route === "/datafn/transact");
      expect(transaction?.body.steps.at(-1).mutation.relations.collections)
        .toEqual([{ $ref: collection, fromResource: "node" }]);
      if (hasAttachment) {
        expect(transaction?.body.steps).toEqual(expect.arrayContaining([
          expect.objectContaining({ mutation: expect.objectContaining({
            record: expect.objectContaining({ file: target })
          }) })
        ]));
      }
      expect(toasts.success).toHaveBeenCalledWith("Copy created");
    });

    it.each([false, true])("chunks a long note and handles a later batch refusal: %s", async (fails) => {
      await seedFlatNote(500);
      refuse = (route, body) => fails && route === "/datafn/mutation" &&
        Array.isArray(body) && body.length === 1 && body[0].operation === "insert";
      await noteAction()?.callback?.();
      const batches = requests.filter(({ route, body }) =>
        route === "/datafn/mutation" && Array.isArray(body) && body[0]?.operation === "insert"
      );
      expect(batches.map(({ body }) => body.length)).toEqual([500, 1]);
      const [header, ...blocks] = batches.flatMap(({ body }) => body);
      expect(header.record.label).toBe("Draft (copy)");
      expect(header.record.mdChildOrder).toEqual(blocks.map(({ id }) => id));
      const { data: [copy] } = await datafn.node.query({ filters: { label: "Draft (copy)" } });
      if (fails) {
        expect(copy).toBeUndefined();
        expect((await datafn.node.query({ filters: { creationContext: header.id } })).data).toEqual([]);
        expect((await datafn.node.select(note.id, { metadata: noteMetadata }))?.mdChildOrder).toHaveLength(500);
        expect(toasts.error).toHaveBeenCalledWith("Couldn't duplicate this item");
        expect(toasts.success).not.toHaveBeenCalled();
      } else {
        expect(copy?.mdChildOrder).toHaveLength(500);
        expect(toasts.success).toHaveBeenCalledWith("Copy created");
      }
    }, 30_000);
  });

  it("refreshes a synced copy without memberships after a stale pull and a failed retry", async () => {
    const namespace = "user:test-copy-refresh";
    const server = await startMemorySyncServer(namespace);
    const storage = new MemoryStorageAdapter();
    const remote = "https://datafn.test/datafn";
    let releaseHeldPull = () => {};
    let signalPreCommitRead = () => {};
    let rejectPreCommitRead = (_error: unknown) => {};
    const held = new Promise<void>((resolve) => { releaseHeldPull = resolve; });
    const preCommitRead = new Promise<void>((resolve, reject) => {
      signalPreCommitRead = resolve;
      rejectPreCommitRead = reject;
    });
    let pulls = 0;
    let copyStarted = false;
    let preCommitPull: Promise<void> | undefined;
    try {
      await datafn.switchContext({
        namespace,
        storage,
        sync: {
          mode: "sync", remote, crossTab: false, ws: false, offlinability: true,
          hydration: { bootResources: ["node"], backgroundResources: [] },
          http: {
            fetch: async (input, init) => {
              const request = new Request(input, init);
              if (request.url.endsWith("/transact")) {
                copyStarted = true;
                preCommitPull = datafn.sync.pullNow();
                await preCommitRead;
                return server.router.handle(request);
              }
              if (copyStarted && request.url.endsWith("/pull")) {
                pulls += 1;
                if (pulls === 1) {
                  try {
                    const stale = await server.router.handle(request);
                    signalPreCommitRead();
                    await held;
                    return stale;
                  } catch (error) {
                    rejectPreCommitRead(error);
                    throw error;
                  }
                }
                if (pulls === 2) return Response.json({ ok: false }, { status: 500 });
              }
              return server.router.handle(request);
            }
          }
        }
      });
      datafnRuntime.set({
        namespace, storage, product: Product.NUCLEUM, mode: "sync",
        storageDbName: null, remoteUrl: remote, bootResources: ["node"],
        backgroundResources: [], destroy: async () => {}
      });
      await datafn.sync.start();
      await vi.waitFor(async () => {
        expect(await storage.getHydrationState("node")).toBe("ready");
      });
      await datafn.sync.pullNow();
      const copy = { id: "node:test-fresh-copy", label: "Fresh copy", contentType: NodeType.NODULAR_MARKDOWN };
      const write = writeResourceCopy([copy], [], []);
      try {
        await Promise.race([preCommitRead, write]);
        expect(await datafn.node.select(copy.id)).toBeFalsy();
      } finally {
        releaseHeldPull();
        await write;
      }
      expect(pulls).toBeGreaterThanOrEqual(3);
      expect(await datafn.node.select(copy.id)).toMatchObject(copy);
    } finally {
      releaseHeldPull();
      await preCommitPull;
      datafnRuntime.set(null);
      await datafn.switchContext({ sync: { mode: "local-only" }, storage: null });
      await server.close();
    }
  }, 15_000);
});
