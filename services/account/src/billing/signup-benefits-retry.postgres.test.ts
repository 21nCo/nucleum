import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Adapter } from "@superfunctions/db";
import type { AuthFnPluginRuntimeContext, AuthFnUserRecord } from "authfn";
import { afterAll, beforeAll, expect, it } from "vitest";
import { resolveAccountAuthNamespace } from "../auth/constants.js";
import { createCloudflareDatabase } from "../db/cloudflare.js";
import { createNodeDatabase } from "../db/node.js";
import { bindSignupMarks, nucleusLifecyclePlugin } from "../plugins/nucleus-lifecycle.js";
import { startDisposablePostgres, waitUntil, type DisposablePostgres } from "../testing/disposable-postgres.js";

let postgres: DisposablePostgres;

beforeAll(async () => {
  postgres = await startDisposablePostgres();
}, 60_000);

afterAll(() => postgres?.stop());

const row = {
  model: "users",
  where: [{ field: "id", operator: "eq" as const, value: "test-user" }],
  namespace: resolveAccountAuthNamespace()
};

/** Signs the test user in where both benefits are already there, so that only the mark is taken away. */
async function signIn(database: Adapter) {
  const config = {
    database,
    namespace: row.namespace,
    pluginRuntime: {
      nucleusLifecycle: { grantSignupBenefits: (_userId: string, onComplete?: () => Promise<void>) => onComplete?.() }
    }
  } as unknown as AuthFnPluginRuntimeContext["config"];
  return nucleusLifecyclePlugin().hooks!.beforeSessionIssue!({ config }, { userId: "test-user" });
}

it.each([
  { name: "node", open: (url: string) => createNodeDatabase(url) },
  { name: "worker", open: (url: string) => createCloudflareDatabase({ ACCOUNT_DB: { connectionString: url } }) }
])("keeps a change that is stored while the $name database takes the signup mark away", async ({ name, open }) => {
  const databaseName = `signup_mark_${name}`;
  postgres.sql("postgres", `CREATE DATABASE ${databaseName}`);
  for (const { sql } of readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../../drizzle/authfn", import.meta.url))
  })) {
    postgres.sql(databaseName, sql.join("\n"));
  }
  const databases = [open(postgres.url(databaseName)), open(postgres.url(databaseName))];
  const [signingIn, changing] = databases.map(({ adapter }) => adapter);
  try {
    const now = new Date();
    const nucleus = { product: "nucleus", signupBenefitsPending: true };
    await bindSignupMarks(signingIn).create({
      model: row.model,
      namespace: row.namespace,
      data: { id: "test-user", metadata: { nucleus }, createdAt: now, updatedAt: now }
    });
    const stored = await signingIn.findOne<AuthFnUserRecord>(row);
    expect(stored?.metadata).toEqual({ nucleus: { ...nucleus, signupBenefitsPending: "test-user" } });

    let signedIn: Promise<unknown> | undefined;
    await changing.transaction(async (trx) => {
      await trx.updateMany({ ...row, data: { metadata: { ...stored!.metadata, disabled: true }, updatedAt: now } });
      signedIn = signIn(signingIn);
      const waiting = "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'";
      expect(await waitUntil(() => postgres.sql(databaseName, waiting) === "1", 40)).toBe(true);
    });
    await signedIn;

    expect((await signingIn.findOne<AuthFnUserRecord>(row))?.metadata).toEqual({
      disabled: true, nucleus: { product: "nucleus" }
    });
  } finally {
    await Promise.all(databases.map((database) => database.close()));
  }
}, 60_000);
