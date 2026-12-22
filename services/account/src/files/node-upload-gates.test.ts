import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { createAdaptorServer } from "@hono/node-server";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { expect, it } from "vitest";
import { cookiePairs, csrfFromCookies } from "../testing/cookies.js";
import { createAccountTestHarness } from "../testing/harness.js";
import { createAccountFileStorage } from "./storage.js";

const authority = "http://account.test";

it.each([
  { gate: "session", method: "POST", status: 401, code: "FILEFN_AUTH_REQUIRED" },
  { gate: "CSRF", method: "POST", status: 403, code: "FILEFN_FORBIDDEN" },
  { gate: "replay scope", method: "POST", status: 409, code: "FILEFN_REPLAY_SCOPE_MISMATCH" },
  { gate: "session", method: "PUT", status: 401, code: "FILEFN_AUTH_REQUIRED" }
])("rejects a Node $method at the $gate gate without starting its body", async ({
  gate, method, status, code
}) => {
  const { app } = createAccountTestHarness({
    authority,
    files: {
      database: memoryAdapter({ debug: false }),
      storage: (regionId) => createAccountFileStorage({
        FILEFN_R2_ACCOUNT_ID: "test-account",
        FILEFN_R2_ACCESS_KEY_ID: "test-access-key",
        FILEFN_R2_SECRET_ACCESS_KEY: "test-secret-key",
        FILEFN_R2_BUCKET: "test-bucket"
      }, regionId, {
        fetch: async () => {
          throw new Error("Rejected requests must not reach storage");
        }
      })
    }
  });
  const headers: Record<string, string> = {
    host: new URL(authority).host,
    "content-type": "application/json",
    "transfer-encoding": "chunked"
  };
  if (gate === "CSRF" || gate === "replay scope") {
    const signup = await app.request(`${authority}/auth/sign-up/password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: authority },
      body: JSON.stringify({
        email: "node-upload-gates@example.test",
        password: "test-password-A1!"
      })
    });
    expect(signup.status).toBe(200);
    const cookies = cookiePairs(signup);
    const csrf = csrfFromCookies(cookies, "nucleus");
    expect(csrf).toBeDefined();
    headers.cookie = cookies.join("; ");
    headers.origin = authority;
    headers["x-authfn-csrf"] = gate === "CSRF" ? "test-invalid-csrf" : csrf!.value;
    if (gate === "replay scope") {
      headers["x-filefn-replay-scope"] = "test-other-scope";
    }
  }

  let bodyState: { flowing: boolean | null; listeners: number } | undefined;
  const globals = {
    Request: Object.getOwnPropertyDescriptor(globalThis, "Request")!,
    Response: Object.getOwnPropertyDescriptor(globalThis, "Response")!
  };
  let server: ReturnType<typeof createAdaptorServer> | undefined;
  try {
    server = createAdaptorServer({
      fetch: async (req, { incoming }) => {
        const response = await app.fetch(req);
        bodyState = {
          flowing: incoming.readableFlowing,
          listeners: incoming.listenerCount("data")
        };
        return response;
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal: AbortSignal.timeout(2_000) });
    const { port } = server.address() as AddressInfo;
    const client = request({
      host: "127.0.0.1",
      port,
      method,
      path: method === "POST" ? "/files/upload/init" : "/files/upload/test-session/parts/1",
      headers,
      agent: false,
      signal: AbortSignal.timeout(2_000)
    });
    try {
      const responseReceived = once(client, "response");
      client.write(Buffer.alloc(16 * 1024, 0x20));
      const [response] = await responseReceived;
      expect(response.statusCode).toBe(status);
      expect(await json(response)).toMatchObject({ error: { code } });
      expect(bodyState).toEqual({ flowing: null, listeners: 0 });
    } finally {
      client.destroy();
    }
  } finally {
    Object.defineProperties(globalThis, globals);
    if (server) {
      const listener = server;
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  }
}, 8_000);
