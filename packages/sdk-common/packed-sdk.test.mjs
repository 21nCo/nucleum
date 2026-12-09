import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { MemotronClient } from "@memotron/sdk";
import { NucleumClient } from "@nucleum/sdk";
import { PointronClient } from "@pointron/sdk";
import { PointronClient as BarePointronClient } from "pointron";

const require = createRequire(import.meta.url);
const credentials = { personalAccessToken: "test-app-account-token" };
const page = { data: [], nextCursor: "next-page" };
const problem = { type: "about:blank", title: "Unauthorized", status: 401 };

/** Serves JSON API fixtures over an ephemeral loopback port for a single test. */
async function serve(t, respond) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const requestData = {
      url: request.url,
      method: request.method,
      authorization: request.headers.authorization,
      idempotencyKey: request.headers["idempotency-key"],
      body: Buffer.concat(chunks).toString("utf8")
    };
    requests.push(requestData);
    const [status, body] = respond(requestData, requests.length);
    response.writeHead(status, {
      "content-type": status >= 400 ? "application/problem+json" : "application/json"
    });
    response.end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, requests };
}

for (const [app, Client] of [
  ["memotron", MemotronClient],
  ["pointron", PointronClient],
  ["nucleum", NucleumClient]
]) {
  test(`${app} tarball exposes the operations and version from its spec`, () => {
    const specPath = path.join(process.env.SDK_REPO, "services/account/openapi", `${app}.json`);
    const spec = JSON.parse(readFileSync(specPath, "utf8"));
    const expected = Object.values(spec.paths)
      .flatMap((methods) => Object.values(methods).map(({ operationId }) => operationId))
      .filter(Boolean);
    const methods = Object.getOwnPropertyNames(Client.prototype).filter((name) => name !== "constructor");
    assert.deepEqual(methods.sort(), expected.sort());
    const entry = require.resolve(`@${app}/sdk`);
    const metadata = JSON.parse(readFileSync(path.join(path.dirname(entry), "../../package.json"), "utf8"));
    assert.equal(metadata.name, `@${app}/sdk`);
    assert.equal(metadata.version, spec.info.version);
    assert.deepEqual(metadata.dependencies ?? {}, {});
  });

  test(`${app} defaults to its own API origin`, async () => {
    const client = new Client({
      fetch: async (url) => {
        assert.equal(url, `https://api.${app}.app/v1/${app}/collections`);
        return Response.json(page);
      }
    });
    assert.deepEqual(await client.listCollections(), page);
  });

  test(`${app} rejects a public HTTP override before handing off the PAT`, async () => {
    let fetched = false;
    await assert.rejects(async () => {
      const client = new Client({
        baseUrl: "http://127.example.test",
        credentials,
        fetch: async () => {
          fetched = true;
          return Response.json(page);
        }
      });
      await client.listCollections();
    }, { name: "RangeError", message: /baseUrl must use HTTPS unless the host is loopback/ });
    assert.equal(fetched, false);
  });

  test(`${app} uses the override for a paginated request and reads problem details`, async (t) => {
    const { baseUrl, requests } = await serve(t, (_, count) => count === 1 ? [200, page] : [401, problem]);
    const client = new Client({ baseUrl, credentials });
    assert.deepEqual(await client.listCollections({ limit: 2, cursor: "next + page" }), page);
    const request = new URL(requests[0].url, baseUrl);
    assert.equal(request.pathname, `/v1/${app}/collections`);
    assert.deepEqual(Object.fromEntries(request.searchParams), { limit: "2", cursor: "next + page" });
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].authorization, "Bearer " + credentials.personalAccessToken);

    await assert.rejects(client.getCollection({ id: "collection/example" }), {
      name: "ApiHttpError", status: 401, declared: true, body: problem
    });
    assert.equal(requests[1].url, `/v1/${app}/collections/collection%2Fexample`);
    await assert.rejects(client.getCollection({ id: ".." }), { kind: "validation" });
    assert.equal(requests.length, 2);
  });
}

test("the client accepts HTTPS and each documented loopback HTTP host", async () => {
  for (const baseUrl of ["https://preview.example.test", "http://127.42.0.1:8080", "http://[::1]", "http://localhost"]) {
    const client = new PointronClient({
      baseUrl,
      credentials,
      fetch: async (url, init) => {
        assert.equal(url, `${baseUrl}/v1/pointron/collections`);
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + credentials.personalAccessToken);
        return Response.json(page);
      }
    });
    assert.deepEqual(await client.listCollections(), page);
  }
});

test("a write retries only with an idempotency key and resends the same body", async (t) => {
  const updated = { id: "collection:test", label: "Renamed" };
  const { baseUrl, requests } = await serve(t, (_, count) =>
    count < 3 ? [503, { status: 503, title: "Unavailable" }] : [200, updated]
  );
  const client = new NucleumClient({
    baseUrl,
    credentials,
    retry: { maxAttempts: 2, baseDelayMs: 0 }
  });
  const params = { id: updated.id, body: { label: updated.label } };
  await assert.rejects(client.updateCollection(params), { status: 503, attempts: 1 });
  const idempotencyKey = "test-write-key";
  assert.deepEqual(await client.updateCollection({ ...params, idempotencyKey }), updated);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].idempotencyKey, undefined);
  assert.deepEqual(requests[1], requests[2]);
  assert.equal(requests[2].idempotencyKey, idempotencyKey);
  assert.equal(requests[2].method, "PATCH");
  assert.deepEqual(JSON.parse(requests[2].body), params.body);
});

test("bare pointron exports the scoped SDK from the same installed version", () => {
  assert.equal(BarePointronClient, PointronClient);
  const manifest = (name) => JSON.parse(
    readFileSync(path.join(process.cwd(), "node_modules", name, "package.json"), "utf8")
  );
  const bare = manifest("pointron");
  assert.deepEqual(bare.dependencies, { "@pointron/sdk": bare.version });
  assert.equal(manifest("@pointron/sdk").version, bare.version);
});
