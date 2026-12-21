import { randomUUID } from "node:crypto";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { cookiePairs, csrfFromCookies } from "../testing/cookies.js";
import { createAccountTestHarness } from "../testing/harness.js";

const authority = "http://billing.account.test";
const opsToken = "test-billing-ops-token";
const internalToken = "test-billing-internal-token";
const forgedSubject = { actorId: "test-other-user", organizationId: "test-other-org" };

describe("regional account billing routes", () => {
  const harness = createAccountTestHarness({ authority, enableRateLimit: false });
  const database = memoryAdapter({ debug: false });
  const app = createApp({
    infra: {
      ...harness.services.infra,
      billing: {
        database,
        env: () => ({ BILLFN_OPS_TOKEN: opsToken, BILLFN_INTERNAL_TOKEN: internalToken })
      }
    },
    deployment: harness.services.deployment,
    integrations: harness.services.integrations
  });
  let ownerId: string;
  let ownerHeaders: Record<string, string>;

  function request(path: string, headers: HeadersInit = {}, body?: object) {
    const requestHeaders = new Headers(headers);
    if (body) requestHeaders.set("content-type", "application/json");
    return app.request(new URL(path, authority), {
      method: body ? "POST" : "GET",
      headers: requestHeaders,
      body: body ? JSON.stringify(body) : undefined
    });
  }

  beforeAll(async () => {
    const signUp = await request("/auth/sign-up/password", { origin: authority }, {
      email: "billing-owner@example.test",
      password: `Test-password-${randomUUID()}!`,
      sessionMode: "cookie"
    });
    expect(signUp.status).toBe(200);
    const cookies = cookiePairs(signUp);
    const csrf = csrfFromCookies(cookies, "nucleus");
    expect(csrf).toBeDefined();
    ownerHeaders = {
      cookie: cookies.join("; "),
      origin: authority,
      "x-authfn-csrf": csrf!.value
    };
    const session = await harness.services.auth.provider.authenticate(new Request(authority, {
      headers: ownerHeaders
    }));
    expect(session?.actorId).toBeTruthy();
    ownerId = session!.actorId;
  });

  afterAll(async () => {
    await database.close();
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

  it("uses the AuthFn actor when checkout includes a body subject and refuses the unavailable plan", async () => {
    const response = await request("/billfn/checkouts", ownerHeaders, {
      subject: forgedSubject, planKey: "test-unavailable-plan", provider: "dodo"
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "BILLFN_NOT_FOUND" } });
    expect(await database.findMany({ model: "billingAccounts", namespace: "billfn", where: [] }))
      .toMatchObject([{ ownerId, ownerType: "user" }]);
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

  it("accepts a full-scope API key as its owning AuthFn actor", async () => {
    const key = await request("/auth/api-keys", ownerHeaders, { name: "full-scope", scopes: ["nucleum:*"] });
    expect(key.status).toBe(201);
    const { data } = await key.json() as { data: { secret: string } };
    const response = await request("/billfn/entitlements", { authorization: `Bearer ${data.secret}` });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { billingAccount: { ownerId, ownerType: "user" } } });
  });

  it("requires the reconciliation token even with a session or the ingress token", async () => {
    const path = "/billfn/ops/reconciliation/jobs/test-missing-job";
    for (const headers of [{}, ownerHeaders, { authorization: `Bearer ${internalToken}` }]) {
      const response = await request(path, headers);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "BILLFN_UNAUTHORIZED" } });
    }
    const accepted = await request(path, { authorization: `Bearer ${opsToken}` });
    expect(accepted.status).toBe(404);
    expect(await accepted.json()).toMatchObject({ error: { code: "BILLFN_NOT_FOUND" } });
  });

  it("requires the ingress token for owner lookup", async () => {
    const path = "/billfn/ops/owner?provider=dodo&ref=test-provider-reference";
    expect((await request(path, { authorization: `Bearer ${opsToken}` })).status).toBe(401);
    const accepted = await request(path, { authorization: `Bearer ${internalToken}` });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ data: { owned: false } });
  });
});
