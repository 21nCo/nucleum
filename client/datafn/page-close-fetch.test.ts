import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchThroughPageClose } from "./page-close-fetch";

const send = vi.fn(
  async (_url: unknown, _init?: RequestInit) => new Response()
);

function post(body: string) {
  return fetchThroughPageClose("/datafn/mutation", { method: "POST", body });
}

beforeEach(() => {
  vi.stubGlobal("fetch", send);
});

afterEach(() => {
  window.dispatchEvent(new Event("pageshow"));
  Reflect.deleteProperty(document, "visibilityState");
  vi.unstubAllGlobals();
  send.mockClear();
});

describe("fetchThroughPageClose", () => {
  it("sends an ordinary request while the page is open", async () => {
    await post("{}");
    expect(send.mock.calls[0][1]?.keepalive).toBeUndefined();
  });

  it("keeps a request alive when the page is closing", async () => {
    window.dispatchEvent(new Event("pagehide"));
    await post("{}");
    expect(send.mock.calls[0][1]).toMatchObject({
      method: "POST",
      body: "{}",
      keepalive: true
    });
  });

  it("keeps a request alive while the page is hidden", async () => {
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true
    });
    await post("{}");
    expect(send.mock.calls[0][1]?.keepalive).toBe(true);
  });

  it("sends bodies past the browser's limit as ordinary requests", async () => {
    window.dispatchEvent(new Event("pagehide"));
    await Promise.all([post("a".repeat(40_000)), post("b".repeat(40_000))]);
    expect(send.mock.calls.map(([, init]) => init?.keepalive)).toEqual([
      true,
      undefined
    ]);
    await post("c".repeat(40_000));
    expect(send.mock.calls[2][1]?.keepalive).toBe(true);
  });

  it("keeps a transaction alive from the start, while the page is still open", async () => {
    const url = "https://account.example.test/datafn/transact";
    await fetchThroughPageClose(url, { method: "POST", body: "{}" });
    expect(send.mock.calls[0][1]).toMatchObject({ body: "{}", keepalive: true });
  });

  it("sends a transaction past the browser's limit as an ordinary request", async () => {
    await fetchThroughPageClose("/datafn/transact", { method: "POST", body: "a".repeat(60_001) });
    expect(send.mock.calls[0][1]?.keepalive).toBeUndefined();
  });
});
