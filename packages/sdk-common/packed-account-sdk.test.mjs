import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { MemotronClient } from "@memotron/sdk";
import { NucleumClient } from "@nucleum/sdk";
import { PointronClient } from "@pointron/sdk";

const account = pathToFileURL(path.join(process.env.SDK_REPO, "services/account/"));
const { serve } = createRequire(new URL("package.json", account))("@hono/node-server");
const { createAccountTestHarness } = await import(new URL("src/testing/harness.ts", account));
const { cookiePairs, csrfFromCookies } = await import(new URL("src/testing/cookies.ts", account));

/** Starts the registered account routes on an ephemeral loopback port. */
function startAccount(t) {
  const harness = createAccountTestHarness({ enableRateLimit: false });
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: harness.app.fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => {
      resolve(`http://127.0.0.1:${port}`);
    });
    server.once("error", reject);
    t.after(async () => {
      try {
        if (server.listening) {
          await new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeAllConnections();
          });
        }
      } finally {
        await harness.reset();
      }
    });
  });
}

/** Creates one test account and issues separate PATs through the AuthFn routes. */
async function mintPatCredentials(baseUrl, app, deniedApp) {
  const signup = await fetch(`${baseUrl}/auth/sign-up/password`, {
    method: "POST",
    headers: { origin: baseUrl, "content-type": "application/json" },
    body: JSON.stringify({
      email: "packed-sdk@example.test",
      password: `Test-password-${randomUUID()}!`,
      sessionMode: "hybrid"
    })
  });
  assert.equal(signup.status, 200);
  const cookies = cookiePairs(signup);
  const csrf = csrfFromCookies(cookies, "nucleus");
  assert.ok(csrf);
  await signup.body.cancel();
  const headers = {
    origin: baseUrl,
    "content-type": "application/json",
    cookie: cookies.join("; "),
    "x-authfn-csrf": csrf.value
  };
  const credentials = {};
  for (const scope of [app, deniedApp]) {
    const response = await fetch(`${baseUrl}/auth/api-keys`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: `packed-sdk-${scope}`, scopes: [`${scope}:*`] })
    });
    assert.equal(response.status, 201);
    const { data } = await response.json();
    assert.ok(data.secret);
    credentials[scope] = { personalAccessToken: data.secret };
  }
  return credentials;
}

/** Checks the HTTP error exported by the installed client and its decoded problem body. */
function expectProblem(promise, status, code) {
  return assert.rejects(promise, (error) => {
    assert.equal(error.name, "ApiHttpError");
    assert.equal(error.status, status);
    assert.equal(error.declared, true);
    assert.equal(error.body.type, "about:blank");
    assert.equal(error.body.status, status);
    assert.equal(error.body.code, code);
    assert.equal(typeof error.body.detail, "string");
    return true;
  });
}

for (const [app, Client, resource, deniedApp] of [
  ["memotron", MemotronClient, "node", "pointron"],
  ["pointron", PointronClient, "objective", "memotron"],
  ["nucleum", NucleumClient, "node", "memotron"]
]) {
  test(`${app} packed SDK works with the account service and app-scoped PATs`, async (t) => {
    const baseUrl = await startAccount(t);
    const credentials = await mintPatCredentials(baseUrl, app, deniedApp);
    const locations = [];
    const replayHeaders = [];
    const client = new Client({
      baseUrl,
      credentials: credentials[app],
      fetch: async (url, init) => {
        const response = await fetch(url, init);
        if (response.ok && init.method === "POST") locations.push(response.headers.get("location"));
        if (init.method === "PATCH") replayHeaders.push(response.headers.get("idempotent-replayed"));
        return response;
      }
    });
    const denied = new Client({ baseUrl, credentials: credentials[deniedApp] });
    await expectProblem(denied.listCollections(), 403, "insufficient_scope");

    const alpha = await client.createCollection({ body: { label: "Alpha", type: "list", resource } });
    const beta = await client.createCollection({ body: { label: "Beta", type: "list", resource } });
    assert.equal(alpha.label, "Alpha");
    assert.equal(beta.label, "Beta");
    assert.notEqual(alpha.id, beta.id);
    assert.deepEqual(locations, [alpha, beta].map(({ id }) => `/v1/${app}/collections/${encodeURIComponent(id)}`));
    assert.deepEqual(await client.getCollection({ id: alpha.id }), alpha);

    const pageOptions = { sort: "label", limit: 1 };
    const first = await client.listCollections(pageOptions);
    assert.deepEqual(first.data, [alpha]);
    assert.ok(first.nextCursor);
    const second = await client.listCollections({ ...pageOptions, cursor: first.nextCursor });
    assert.deepEqual(second, { data: [beta], nextCursor: null });

    const patch = { id: alpha.id, body: { label: "Renamed" }, idempotencyKey: "test-rename" };
    const updated = await client.updateCollection(patch);
    assert.equal(updated.label, "Renamed");
    assert.deepEqual(await client.updateCollection(patch), updated);
    assert.deepEqual(replayHeaders, [null, "true"]);
    await expectProblem(client.updateCollection({ ...patch, body: { label: "Different" } }),
      422, "idempotency_key_reused");
    assert.deepEqual(await client.getCollection({ id: alpha.id }), updated);
  });
}
