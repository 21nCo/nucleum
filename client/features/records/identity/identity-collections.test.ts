import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pages: [] as unknown[][],
  queries: [] as Record<string, unknown>[]
}));

vi.mock("@nucleum/datafn/datafn.store", () => ({
  datafn: {
    table: () => ({
      query: async (query: Record<string, unknown>) => {
        mocks.queries.push(query);
        return { data: mocks.pages.shift() ?? [] };
      }
    })
  }
}));

import {
  containsPattern,
  namePattern,
  queryCollectionsNamed
} from "@nucleum/features/records/identity/identity-collections";
import { Resource } from "@nucleum/datafn/resource.enum";

beforeEach(() => {
  mocks.pages = [];
  mocks.queries = [];
});

describe("collection name patterns", () => {
  it("matches the name anywhere", () => {
    expect(containsPattern("Old team")).toBe("%Old team%");
  });

  it("turns LIKE wildcards and the escape character into one-character wildcards", () => {
    expect(containsPattern("50%_off\\now")).toBe("%50__off_now%");
  });

  it("matches a whole name for the exact lookup", () => {
    expect(namePattern("50%")).toBe("50_");
  });
});

describe("queryCollectionsNamed", () => {
  const lookalikes = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, index) => ({
      id: `collection:${prefix}${index}`,
      label: `50${String(index).padStart(2, "0").slice(-2)}`
    }));

  it("pages past lookalike names until it finds the name itself", async () => {
    mocks.pages = [
      lookalikes(200, "a"),
      [...lookalikes(10, "b"), { id: "collection:x", label: "50%%" }]
    ];
    const named = await queryCollectionsNamed(Resource.node, "50%%");
    expect(named.map((c) => c.id)).toEqual(["collection:x"]);
    expect(mocks.queries.map((q) => q.offset)).toEqual([0, 200]);
  });

  it("matches in any letter case and stops when the names run out", async () => {
    mocks.pages = [[{ id: "collection:w", label: "Work" }]];
    expect(
      (await queryCollectionsNamed(Resource.node, "work")).map((c) => c.id)
    ).toEqual(["collection:w"]);
    mocks.pages = [lookalikes(3, "c")];
    expect(await queryCollectionsNamed(Resource.node, "50%%")).toEqual([]);
    expect(mocks.queries.at(-1)?.offset).toBe(0);
  });
});
