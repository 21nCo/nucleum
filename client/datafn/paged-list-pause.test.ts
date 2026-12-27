import { get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPagedListStore, type PagedListPageRequest } from "./paged-list.store";

type Row = { id: string };

/** A pager over 400 rows whose requests the test answers one at a time. */
function createPausablePager() {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: `r${index}` }));
  const canRead = writable(true);
  const requests: PagedListPageRequest[] = [];
  let answers: (() => void)[] = [];
  const pager = createPagedListStore<Row>({
    canRead,
    fetchPage: (request) => {
      requests.push(request);
      return new Promise((resolve) =>
        answers.push(() =>
          resolve(rows.slice(request.offset, request.offset + request.limit))
        )
      );
    }
  });
  pager.subscribe(() => {});
  return {
    pager,
    canRead,
    requests,
    setFirstPage: () => pager.setFirstPage(rows.slice(0, 50)),
    /** Answers what is in flight and waits for what follows from it. */
    async answer() {
      const due = answers;
      answers = [];
      due.forEach((resolve) => resolve());
      await vi.advanceTimersByTimeAsync(0);
    }
  };
}

/** Loads three later pages, whose refresh then takes two requests. */
async function createLoadedPager() {
  const list = createPausablePager();
  list.setFirstPage();
  for (let page = 0; page < 3; page += 1) {
    void list.pager.loadMore();
    await list.answer();
  }
  list.requests.length = 0;
  return list;
}

const refresh = [
  { offset: 50, limit: 100 },
  { offset: 150, limit: 50 }
];

describe("createPagedListStore while it may not read", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("stops a refresh between its requests and runs it once afterwards", async () => {
    const list = await createLoadedPager();
    list.setFirstPage();
    list.canRead.set(false);
    await list.answer();
    expect(list.requests).toEqual([refresh[0]]);
    expect(get(list.pager).items).toHaveLength(200);

    list.requests.length = 0;
    list.canRead.set(true);
    await list.answer();
    await list.answer();
    await list.answer();
    expect(list.requests).toEqual(refresh);
    expect(get(list.pager).items).toHaveLength(200);
  });

  it("holds a queued refresh and joins it with a new first page", async () => {
    const list = await createLoadedPager();
    void list.pager.loadMore();
    list.setFirstPage();
    list.canRead.set(false);
    await list.answer();
    expect(list.requests).toEqual([{ offset: 200, limit: 50 }]);

    list.requests.length = 0;
    list.canRead.set(true);
    list.setFirstPage();
    await list.answer();
    await list.answer();
    await list.answer();
    expect(list.requests).toEqual([
      { offset: 50, limit: 100 },
      { offset: 150, limit: 100 }
    ]);
  });

  it("loads a page asked for meanwhile once afterwards", async () => {
    const list = await createLoadedPager();
    list.canRead.set(false);
    void list.pager.loadMore();
    void list.pager.loadMore();
    await list.answer();
    expect(list.requests).toEqual([]);
    list.canRead.set(true);
    await list.answer();
    await list.answer();
    expect(list.requests).toEqual([{ offset: 200, limit: 50 }]);
    expect(get(list.pager).items).toHaveLength(250);
  });

  it("drops what came due when it is reset", async () => {
    const list = await createLoadedPager();
    list.canRead.set(false);
    void list.pager.loadMore();
    list.pager.reset();
    list.canRead.set(true);
    await list.answer();
    expect(list.requests).toEqual([]);
  });
});
