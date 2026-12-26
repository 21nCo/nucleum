import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { datafnRuntime, destroyNucleumDatafn } from "./datafn.store";
import {
  createDirectServer,
  openDirectDatafn,
  refuse,
  refuseOverRateLimit
} from "../../tests/fixtures/direct-datafn";

let server: ReturnType<typeof createDirectServer>;

function settingsReads() {
  return server.requests.filter(({ body }) => body?.resource === "kv").length;
}

function refuseTwice(retryAfterSeconds?: number) {
  let refusals = 2;
  server.intercept = () =>
    refusals-- > 0 ? refuseOverRateLimit(retryAfterSeconds) : undefined;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  server = createDirectServer();
});

afterEach(async () => {
  vi.useRealTimers();
  server.intercept = undefined;
  await destroyNucleumDatafn();
  vi.unstubAllGlobals();
});

describe("startup read of the encryption settings", () => {
  it("waits as long as the server asks and then opens", async () => {
    refuseTwice(20);
    const opening = openDirectDatafn();

    await vi.waitFor(() => expect(settingsReads()).toBe(1));
    await vi.advanceTimersByTimeAsync(19_000);
    expect(settingsReads()).toBe(1);
    expect(get(datafnRuntime)).toBeNull();

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(settingsReads()).toBe(2));
    await vi.advanceTimersByTimeAsync(20_000);

    expect((await opening).mode).toBe("sync-direct");
    expect(settingsReads()).toBe(3);
  });

  it("waits longer after each refusal that names no time", async () => {
    refuseTwice();
    const opening = openDirectDatafn();

    await vi.waitFor(() => expect(settingsReads()).toBe(1));
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(settingsReads()).toBe(2));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(settingsReads()).toBe(2);
    await vi.advanceTimersByTimeAsync(1_000);

    expect((await opening).mode).toBe("sync-direct");
  });

  it("still fails at once on any other error", async () => {
    server.intercept = () => refuse("INTERNAL");

    await expect(openDirectDatafn()).rejects.toMatchObject({
      code: "INTERNAL"
    });
    expect(settingsReads()).toBe(1);
  });
});
