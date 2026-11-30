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
  CollectionNameUndecidedError,
  NAMED_LOOKUP_PAGE_LIMIT,
  containsPattern,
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

  it("matches in any letter case, ignores spaces around a saved name, and stops when the names run out", async () => {
    mocks.pages = [[{ id: "collection:w", label: " Work " }]];
    expect(
      (await queryCollectionsNamed(Resource.node, "work")).map((c) => c.id)
    ).toEqual(["collection:w"]);
    mocks.pages = [lookalikes(3, "c")];
    expect(await queryCollectionsNamed(Resource.node, "50%%")).toEqual([]);
    expect(mocks.queries.at(-1)?.offset).toBe(0);
  });

  it("looks names up by what they contain, so padded names are found", async () => {
    mocks.pages = [[]];
    await queryCollectionsNamed(Resource.node, " Work ");
    expect(mocks.queries[0]?.filters).toMatchObject({
      label: { $ilike: "%Work%" }
    });
  });

  it("stops after its page limit and reports the name as undecided", async () => {
    mocks.pages = Array.from({ length: NAMED_LOOKUP_PAGE_LIMIT + 2 }, (_, index) =>
      lookalikes(200, `p${index}`)
    );
    await expect(queryCollectionsNamed(Resource.node, "a")).rejects.toBeInstanceOf(
      CollectionNameUndecidedError
    );
    expect(mocks.queries).toHaveLength(NAMED_LOOKUP_PAGE_LIMIT);
  });
});
