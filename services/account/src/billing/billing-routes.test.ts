import { createHmac, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { AuthFnRegionMismatchError } from "authfn";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { MAX_BILLING_WEBHOOK_BYTES, registerAccountBillingRoutes } from "./routes.js";
import { createAccountBillFn } from "./server.js";
import { cookiePairs, csrfFromCookies } from "../testing/cookies.js";
import { createAccountTestHarness } from "../testing/harness.js";
import { createCapturedLogger } from "../testing/logger.js";

const authority = "http://billing.account.test";
const opsToken = "test-billing-ops-token";
const internalToken = "test-billing-internal-token";
const dodoApiKey = "test-dodo-api-key";
const dodoWebhookSecret = ["whsec", Buffer.from("test-dodo-webhook-secret").toString("base64")].join("_");
const forgedSubject = { actorId: "test-other-user", organizationId: "test-other-org" };

describe("regional account billing routes", () => {
  const harness = createAccountTestHarness({ authority, enableRateLimit: false });
  const app = createApp({
    infra: {
      ...harness.services.infra,
      billing: {
        env: () => ({
          BILLFN_OPS_TOKEN: opsToken,
          BILLFN_INTERNAL_TOKEN: internalToken,
          BILLFN_DODO_API_KEY: dodoApiKey,
          BILLFN_DODO_WEBHOOK_SECRET: dodoWebhookSecret
        })
      }
    },
    deployment: harness.services.deployment,
    integrations: harness.services.integrations
  });
  let ownerId: string;
  let ownerHeaders: Record<string, string>;
  let secondUserId: string;
  let secondUserHeaders: Record<string, string>;

  function request(path: string, headers: HeadersInit = {}, body?: object) {
    const requestHeaders = new Headers(headers);
    if (body) requestHeaders.set("content-type", "application/json");
    return app.request(new URL(path, authority), {
      method: body ? "POST" : "GET",
      headers: requestHeaders,
      body: body ? JSON.stringify(body) : undefined
    });
  }

  async function signUpUser(email: string): Promise<{ userId: string; headers: Record<string, string> }> {
    const signUp = await request("/auth/sign-up/password", { origin: authority }, {
      email,
      password: `Test-password-${randomUUID()}!`,
      sessionMode: "cookie"
    });
    expect(signUp.status).toBe(200);
    const cookies = cookiePairs(signUp);
    const csrf = csrfFromCookies(cookies, "nucleus");
    expect(csrf).toBeDefined();
    const headers = {
      cookie: cookies.join("; "),
      origin: authority,
      "x-authfn-csrf": csrf!.value
    };
    const session = await harness.services.auth.provider.authenticate(new Request(authority, { headers }));
    expect(session?.actorId).toBeTruthy();
    return { userId: session!.actorId, headers };
  }

  beforeAll(async () => {
    const first = await signUpUser("billing-owner@example.test");
    ownerId = first.userId;
    ownerHeaders = first.headers;
    const second = await signUpUser("billing-second@example.test");
    secondUserId = second.userId;
    secondUserHeaders = second.headers;
    expect(secondUserId).not.toBe(ownerId);
  });

  afterAll(async () => {
    await harness.reset();
  });

  it.each(["/entitlements", "/status", "/catalog/"])("requires a session for %s", async (path) => {
    const response = await request(`/billfn${path}?${new URLSearchParams(forgedSubject)}`);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "BILLFN_UNAUTHENTICATED" } });
  });

  it("requires a session before reading a checkout request body", async () => {
    const response = await app.request(new URL("/billfn/checkouts", authority), {
      method: "POST",
      body: "invalid JSON"
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "BILLFN_UNAUTHENTICATED" } });
  });

  it("uses the AuthFn actor for entitlements even when the query names another subject", async () => {
    const response = await request(`/billfn/entitlements?${new URLSearchParams(forgedSubject)}`, ownerHeaders);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { billingAccount: { ownerId, ownerType: "user" } } });
  });

  it("isolates billing accounts between two real AuthFn sessions even with forged subject inputs", async () => {
    const queryResponse = await request(
      `/billfn/entitlements?${new URLSearchParams({ actorId: ownerId })}`,
      secondUserHeaders
    );
    expect(queryResponse.status).toBe(200);
    expect(await queryResponse.json()).toMatchObject({
      data: { billingAccount: { ownerId: secondUserId, ownerType: "user" } }
    });
    const checkoutResponse = await request("/billfn/checkouts", secondUserHeaders, {
      subject: { actorId: ownerId },
      planKey: "test-unavailable-plan",
      provider: "dodo"
    });
    expect(checkoutResponse.status).toBe(404);
    const accounts = await harness.services.infra.database.findMany<{ ownerId: string; ownerType: string }>({
      model: "billingAccounts",
      namespace: "billfn",
      where: []
    });
    expect(accounts).toMatchObject([
      { ownerId, ownerType: "user" },
      { ownerId: secondUserId, ownerType: "user" }
    ]);
  });

  it("uses the AuthFn actor when checkout includes a body subject and refuses the unavailable plan", async () => {
    const response = await request("/billfn/checkouts", ownerHeaders, {
      subject: forgedSubject, planKey: "test-unavailable-plan", provider: "dodo"
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "BILLFN_NOT_FOUND" } });
    expect(await harness.services.infra.database.findMany({
      model: "billingAccounts",
      namespace: "billfn",
      where: [{ field: "ownerId", operator: "eq", value: ownerId }]
    })).toMatchObject([{ ownerId, ownerType: "user" }]);
  });

  it("looks up only the authenticated actor's billing account when both users already have one", async () => {
    const accounts = await harness.database.findMany<{ ownerId: string; ownerType: string }>({
      model: "billingAccounts",
      namespace: "billfn",
      where: []
    });
    expect(accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ ownerId, ownerType: "user" }),
      expect.objectContaining({ ownerId: secondUserId, ownerType: "user" })
    ]));

    const findAccount = vi.spyOn(harness.database, "findOne");
    try {
      const response = await request("/billfn/checkouts", secondUserHeaders, {
        subject: { actorId: ownerId },
        planKey: "test-unavailable-plan",
        provider: "dodo"
      });
      expect(response.status).toBe(404);
      const accountLookups = findAccount.mock.calls
        .map(([query]) => query)
        .filter(({ model, namespace }) => model === "billingAccounts" && namespace === "billfn")
        .map(({ where }) => where);
      expect(accountLookups).toEqual([
        [{ field: "id", operator: "eq", value: `ba_user_${secondUserId}` }]
      ]);
    } finally {
      findAccount.mockRestore();
    }
  });

  it("requires the AuthFn CSRF token for cookie-authenticated checkout", async () => {
    const headers = new Headers(ownerHeaders);
    headers.delete("x-authfn-csrf");
    const response = await request("/billfn/checkouts", headers, { planKey: "test-plan" });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "BILLFN_UNAUTHORIZED", message: "Invalid CSRF token" } });
  });

  it.each([
    { name: "app-scoped", scopes: ["memotron:*"] },
    { name: "read-only", scopes: ["nucleum:read"] },
    { name: "scopeless", scopes: [] }
  ])("refuses a $name API key on billing reads and writes", async ({ name, scopes }) => {
    const key = await request("/auth/api-keys", ownerHeaders, { name, scopes });
    expect(key.status).toBe(201);
    const { data } = await key.json() as { data: { secret: string } };
    const headers = { authorization: `Bearer ${data.secret}` };
    for (const response of [
      await request("/billfn/entitlements", headers),
      await request("/billfn/checkouts", headers, { planKey: "test-plan" })
    ]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "BILLFN_UNAUTHORIZED" } });
    }
  });

  it("refuses customer refunds before reaching the provider", async () => {
    const providerFetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const path of ["/billfn/subscriptions/refund", "/billfn/subscriptions/refund/"]) {
        const response = await request(path, ownerHeaders, { mode: "full" });
        expect(response.status, path).toBe(403);
        expect(await response.json()).toMatchObject({
          error: { code: "BILLFN_UNAUTHORIZED", message: "Refunds are not available to customers" }
        });
      }
      expect((await request("/billfn/subscriptions/refund", {}, { mode: "full" })).status).toBe(401);
      expect(providerFetch).not.toHaveBeenCalled();
    } finally {
      providerFetch.mockRestore();
    }
  });

  it("leaves refunds out of the advertised capabilities", async () => {
    const response = await request("/billfn/status", ownerHeaders);
    expect(response.status).toBe(200);
    const { data } = await response.json() as { data: { capabilities: string[]; providers: string[] } };
    expect(data.capabilities).toContain("subscription.cancel");
    expect(data.capabilities).not.toContain("subscription.refund");
    expect(data.providers).toEqual(["dodo"]);
  });

  it("accepts a full-scope API key as its owning AuthFn actor", async () => {
    const key = await request("/auth/api-keys", ownerHeaders, { name: "full-scope", scopes: ["nucleum:*"] });
    expect(key.status).toBe(201);
    const { data } = await key.json() as { data: { secret: string } };
    const response = await request("/billfn/entitlements", { authorization: `Bearer ${data.secret}` });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { billingAccount: { ownerId, ownerType: "user" } } });
  });

  it("requires the reconciliation Bearer token even with a session, raw token, or ingress token", async () => {
    const path = "/billfn/ops/reconciliation/jobs/test-missing-job";
    for (const headers of [
      {},
      ownerHeaders,
      { authorization: opsToken },
      { authorization: `Bearer ${internalToken}` }
    ]) {
      const response = await request(path, headers);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "BILLFN_UNAUTHORIZED" } });
    }
    const accepted = await request(path, { authorization: `Bearer ${opsToken}` });
    expect(accepted.status).toBe(404);
    expect(await accepted.json()).toMatchObject({ error: { code: "BILLFN_NOT_FOUND" } });
  });

  it("denies reconciliation routes by default when BILLFN_OPS_TOKEN is absent", async () => {
    const unconfiguredApp = createApp({
      infra: { ...harness.services.infra, billing: { env: () => ({ BILLFN_INTERNAL_TOKEN: internalToken }) } },
      deployment: harness.services.deployment,
      integrations: harness.services.integrations
    });
    const response = await unconfiguredApp.request(
      new URL("/billfn/ops/reconciliation/jobs/test-missing-job", authority),
      { headers: { authorization: `Bearer ${opsToken}` } }
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "BILLFN_UNAUTHORIZED" } });
  });

  it("requires the ingress token for owner lookup", async () => {
    const path = "/billfn/ops/owner?provider=dodo&ref=test-provider-reference";
    expect((await request(path, { authorization: `Bearer ${opsToken}` })).status).toBe(401);
    const accepted = await request(path, { authorization: `Bearer ${internalToken}` });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ data: { owned: false } });
  });

  it("routes Dodo webhooks directly to signature verification without requiring an AuthFn session", async () => {
    const response = await request("/billfn/webhooks/dodo", {
      "webhook-id": "msg_test_1",
      "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
      "webhook-signature": "v1,invalid-signature"
    }, { type: "subscription.active", data: { subscription_id: "sub_test_1" } });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "BILLFN_WEBHOOK_SIGNATURE_INVALID" } });
  });

  it("verifies the Dodo signature over the exact webhook text it received", async () => {
    const id = "msg_test_signed";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = '{ "type":"test.unhandled",\n  "data": { "note": "caf\u00e9 \u20ac" } }';
    const signature = createHmac("sha256", Buffer.from(dodoWebhookSecret.slice("whsec_".length), "base64"))
      .update(`${id}.${timestamp}.${body}`)
      .digest("base64");
    const deliver = (text: string) => app.request(new URL("/billfn/webhooks/dodo", authority), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": timestamp,
        "webhook-signature": `v1,${signature}`
      },
      body: text
    });
    const altered = await deliver(`${body} `);
    expect(altered.status).toBe(401);
    expect(await altered.json()).toMatchObject({ error: { code: "BILLFN_WEBHOOK_SIGNATURE_INVALID" } });
    const accepted = await deliver(body);
    expect(accepted.status, await accepted.clone().text()).toBe(200);
  });

  it.each([
    { name: "declared", path: "/billfn/webhooks/dodo", declared: true },
    { name: "streamed", path: "/billfn/webhooks/dodo", declared: false },
    { name: "streamed to a trailing-slash path", path: "/billfn/webhooks/dodo/", declared: false }
  ])("stops reading a $name webhook body over the limit", async ({ path, declared }) => {
    const chunk = new Uint8Array(65_536);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
        if (sent >= MAX_BILLING_WEBHOOK_BYTES * 8) controller.close();
      }
    });
    const response = await app.request(new Request(new URL(path, authority), {
      method: "POST",
      headers: declared ? { "content-length": String(MAX_BILLING_WEBHOOK_BYTES * 8) } : {},
      body,
      duplex: "half"
    } as RequestInit));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "BILLFN_PAYLOAD_TOO_LARGE" } });
    expect(sent).toBeLessThanOrEqual(MAX_BILLING_WEBHOOK_BYTES + chunk.byteLength * 2);
  });

  it("passes a webhook body at the limit on to signature verification", async () => {
    const response = await app.request(new URL("/billfn/webhooks/dodo", authority), {
      method: "POST",
      body: "x".repeat(MAX_BILLING_WEBHOOK_BYTES)
    });
    expect(response.status).toBe(401);
  });

  it("preserves AuthFn region mismatch status, code, and redirect details on billing routes", async () => {
    const details = { regionId: "useast", authority: "https://account-useast.test" };
    const mismatchApp = new Hono();
    const billing = createAccountBillFn({
      auth: {
        provider: {
          authenticate: vi.fn(async () => {
            throw new AuthFnRegionMismatchError("Wrong region", details);
          })
        },
        authorizeMutation: vi.fn(async () => {
          throw new AuthFnRegionMismatchError("Wrong region", details);
        })
      } as unknown as Parameters<typeof createAccountBillFn>[0]["auth"],
      database: memoryAdapter({ debug: false }),
      regionId: "insouth",
      env: {},
      logger: createCapturedLogger().logger
    });
    registerAccountBillingRoutes(mismatchApp, async () => billing);
    const response = await mismatchApp.request(new URL("/billfn/entitlements", authority));
    expect(response.status).toBe(409);
    expect(response.headers.get("x-request-id")).toBeTruthy();
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "AUTHFN_REGION_MISMATCH", details }
    });
  });

  it("disables every /billfn route when BILLFN_ENABLED is false", async () => {
    const disabledApp = createApp({
      infra: {
        ...harness.services.infra,
        billing: {
          env: () => ({
            BILLFN_ENABLED: "false",
            BILLFN_OPS_TOKEN: opsToken,
            BILLFN_INTERNAL_TOKEN: internalToken
          })
        }
      },
      deployment: harness.services.deployment,
      integrations: harness.services.integrations
    });
    for (const [method, path, headers] of [
      ["GET", "/billfn/entitlements", ownerHeaders],
      ["GET", "/billfn/ops/owner?provider=dodo&ref=sub_1", { authorization: `Bearer ${internalToken}` }],
      ["GET", "/billfn/ops/reconciliation/jobs/job_1", { authorization: `Bearer ${opsToken}` }],
      ["POST", "/billfn/webhooks/dodo", {}]
    ] as const) {
      const response = await disabledApp.request(new URL(path, authority), { method, headers });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });
});
