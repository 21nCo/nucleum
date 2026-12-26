import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { datafnRuntime, destroyNucleumDatafn } from "./datafn.store";
import {
  createDirectServer,
  openDirectDatafn,
  refuseOverRateLimit
} from "../../tests/fixtures/direct-datafn";

let server: ReturnType<typeof createDirectServer>;

function settingsReads() {
  return server.requests.filter(({ body }) => body?.resource === "kv").length;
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
    let refusals = 2;
    server.intercept = ({ body }) =>
      body?.resource === "kv" && refusals-- > 0
        ? refuseOverRateLimit(20)
        : undefined;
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
    let refusals = 2;
    server.intercept = () =>
      refusals-- > 0 ? refuseOverRateLimit() : undefined;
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
    server.intercept = () =>
      Response.json(
        { ok: false, error: { code: "INTERNAL", message: "Broken" } },
        { status: 500 }
      );

    await expect(openDirectDatafn()).rejects.toMatchObject({
      code: "INTERNAL"
    });
    expect(settingsReads()).toBe(1);
  });
});
