import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { datafnRuntime, destroyNucleumDatafn } from "./datafn.store";
import {
  createDirectServer,
  openDirectDatafn,
  refuse,
  refuseOverRateLimit,
  signInElsewhere
} from "../../tests/fixtures/direct-datafn";

let server: ReturnType<typeof createDirectServer>;

function settingsReads() {
  return server.requests.filter(({ body }) => body?.resource === "kv").length;
}

function refuseTwice(retryAfterSeconds?: number) {
  let refusals = 2;
  server.intercept = ({ endpoint }) =>
    endpoint !== "session" && refusals-- > 0 ? refuseOverRateLimit(retryAfterSeconds) : undefined;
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

  it("stops waiting when the runtime is closed, and opens nothing later", async () => {
    refuseTwice(20);
    const opening = expect(openDirectDatafn()).rejects.toThrow();
    await vi.waitFor(() => expect(settingsReads()).toBe(1));
    await vi.advanceTimersByTimeAsync(1_000);
    await destroyNucleumDatafn();
    await opening;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settingsReads()).toBe(1);
    expect(get(datafnRuntime)).toBeNull();
  });

  it.each(["user-two", undefined])(
    "stops when the next answer is not for its own account (signed in: %s)",
    async (signedIn) => {
      refuseTwice(20);
      const opening = expect(openDirectDatafn()).rejects.toMatchObject({
        code: "RATE_LIMITED"
      });
      await vi.waitFor(() => expect(settingsReads()).toBe(1));
      signInElsewhere(signedIn);
      await vi.advanceTimersByTimeAsync(20_000);

      await opening;
      expect(settingsReads()).toBe(1);
      expect(get(datafnRuntime)).toBeNull();
    }
  );

  /** The answer of the real session route over its limit, which names the end of the window. */
  const refuseSession = () =>
    Response.json(
      {
        ok: false,
        requestId: "test-request",
        error: {
          code: "AUTHFN_RATE_LIMITED",
          message: "Too many requests",
          retryable: true,
          details: { resetAt: new Date(Date.now() + 20_000).toISOString() }
        }
      },
      { status: 429 }
    );

  it.each([
    ["without a time", () => refuseOverRateLimit(), 4_000],
    ["until a named time", refuseSession, 20_000]
  ])("asks again when the server refuses %s to say who is signed in", async (_name, answer, wait) => {
    let isRefused = false;
    server.intercept = ({ endpoint }) => {
      if (endpoint !== "session") return settingsReads() === 1 ? refuseOverRateLimit(5) : undefined;
      if (isRefused || settingsReads() < 2) return undefined;
      isRefused = true;
      return answer();
    };
    const opening = openDirectDatafn();
    opening.catch(() => undefined);

    await vi.waitFor(() => expect(settingsReads()).toBe(1));
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(isRefused).toBe(true));
    await vi.advanceTimersByTimeAsync(wait - 1_000);
    expect(settingsReads()).toBe(2);
    expect(get(datafnRuntime)).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);

    expect((await opening).mode).toBe("sync-direct");
    expect(settingsReads()).toBe(3);
  });

  it("still fails at once on any other error", async () => {
    server.intercept = () => refuse("INTERNAL");

    await expect(openDirectDatafn()).rejects.toMatchObject({
      code: "INTERNAL"
    });
    expect(settingsReads()).toBe(1);
  });
});
