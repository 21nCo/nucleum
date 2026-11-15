import { describe, expect, it } from "vitest";
import {
  buildMemotronImport,
  cleanMemotronItem
} from "../../../scripts/dev/real-data/memotron-import";

// Synthetic records only; shaped like raw Memotron DynamoDB items.
const base = {
  PK: "user:fake#node",
  SK: "node:a",
  GSI1SK: "x",
  userId: "user:fake",
  spaceId: "space:fake",
  createdAt: "2026-01-01T00:00:00.000Z",
  modifiedAt: "2026-01-02T00:00:00.000Z",
  modifiedAtUnix: 1767312000
};

describe("cleanMemotronItem", () => {
  it("strips DynamoDB keys, decodes JSON strings and drops placeholders", () => {
    const cleaned = cleanMemotronItem({
      ...base,
      id: "node:a",
      body: '{"text":"hello","indent":0}',
      metadata: "$NONE",
      label: null,
      creationContext: "None",
      children: '["node:b"]',
      notes: "[not json]",
      config: { isWidened: true, extra: "$NONE" }
    });
    expect(cleaned).toEqual({
      id: "node:a",
      createdAt: "2026-01-01T00:00:00.000Z",
      modifiedAt: "2026-01-02T00:00:00.000Z",
      body: { text: "hello", indent: 0 },
      children: ["node:b"],
      notes: "[not json]",
      config: { isWidened: true }
    });
  });

  it("falls back to SK for the id and rejects items without one", () => {
    expect(cleanMemotronItem({ SK: "file:1", label: "x" })?.id).toBe("file:1");
    expect(cleanMemotronItem({ label: "x" })).toBeUndefined();
  });
});

describe("buildMemotronImport", () => {
  it("maps partitions to DataFn rows, coerces numbers and drops dangling joins", () => {
    const { payload, summary } = buildMemotronImport({
      node: [
        {
          ...base,
          id: "node:a",
          contentType: "SIMPLE_TEXT",
          label: "A",
          children: ["node:b"],
          collections: ["collection:c"],
          properties: [{ id: "property:missing", value: "x" }],
          file: "file:f",
          parent: "node:gone"
        },
        { ...base, SK: "node:b", id: "node:b", contentType: "LIST" }
      ],
      file: [
        {
          ...base,
          id: "file:f",
          label: "f.png",
          type: "image/png",
          size: "2048",
          url: "https://example.invalid/f.png"
        }
      ],
      collection: [
        {
          ...base,
          id: "collection:c",
          label: "C",
          type: "TYPED",
          resource: "node",
          typeToExtend: "",
          views: ["view:missing"],
          properties: []
        }
      ],
      link: [
        {
          ...base,
          id: "link:1",
          in: "node:a",
          out: "node:b",
          linkType: "DIRECT",
          location: "$NONE"
        },
        {
          ...base,
          id: "link:2",
          in: "node:a",
          out: "$NONE",
          linkType: "DIRECT"
        }
      ],
      somethingElse: [{ id: "x:1" }]
    });

    expect(payload.resources.node).toHaveLength(2);
    const nodeA = payload.resources.node.find((row) => row.id === "node:a");
    expect(nodeA).toMatchObject({
      contentType: "SIMPLE_TEXT",
      mdChildOrder: ["node:b"],
      file: "file:f",
      updatedAt: "2026-01-02T00:00:00.000Z"
    });
    expect(nodeA).not.toHaveProperty("parent");
    expect(nodeA).not.toHaveProperty("PK");
    expect(nodeA).not.toHaveProperty("userId");
    expect(payload.resources.file[0].size).toBe(2048);
    expect(payload.resources.collection[0]).not.toHaveProperty("typeToExtend");
    expect(payload.joins?.join_node_links_node).toEqual([
      expect.objectContaining({
        from: "node:a",
        to: "node:b",
        linkType: "DIRECT"
      })
    ]);
    expect(payload.joins?.join_node_collections_collection).toEqual([
      expect.objectContaining({ from: "node:a", to: "collection:c" })
    ]);
    expect(payload.joins).not.toHaveProperty("join_collection_views_view");
    expect(payload.joins).not.toHaveProperty(
      "join_node_propertyValues_property"
    );

    expect(summary.coercions["file.size: string → number"]).toBe(1);
    expect(summary.skipped).toMatchObject({
      "somethingElse: no matching DataFn resource": 1,
      "join_collection_views_view: view record not in the export": 1,
      "join_node_propertyValues_property: property record not in the export": 1,
      "link: missing in/out endpoint": 1
    });
    expect(
      summary.fieldDrops["node.parent: points at a record not in the export"]
    ).toBe(1);
  });

  it("coerces a string view density to a number", () => {
    const { payload } = buildMemotronImport({
      view: [{ id: "view:v", label: "V", layout: "GRID", density: "1.5" }]
    });
    expect(payload.resources.view[0].density).toBe(1.5);
  });
});
