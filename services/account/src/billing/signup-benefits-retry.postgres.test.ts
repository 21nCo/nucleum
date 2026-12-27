import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { AuthFnPluginRuntimeContext } from "authfn";
import { afterAll, beforeAll, expect, it } from "vitest";
import { resolveAccountAuthNamespace } from "../auth/constants.js";
import { createCloudflareDatabase } from "../db/cloudflare.js";
import { createNodeDatabase } from "../db/node.js";
import { nucleusLifecyclePlugin, withSignupMarks } from "../plugins/nucleus-lifecycle.js";
import { startDisposablePostgres, type DisposablePostgres } from "../testing/disposable-postgres.js";

let postgres: DisposablePostgres;

beforeAll(async () => {
  postgres = await startDisposablePostgres();
}, 60_000);

afterAll(() => postgres?.stop());

const namespace = resolveAccountAuthNamespace();

it.each([
  { name: "node", open: (url: string) => createNodeDatabase(url) },
  { name: "worker", open: (url: string) => createCloudflareDatabase({ ACCOUNT_DB: { connectionString: url } }) }
])("stores a user and its signup mark together in the $name database, and takes the mark away", async ({ name, open }) => {
  const databaseName = `signup_mark_${name}`;
  postgres.sql("postgres", `CREATE DATABASE ${databaseName}`);
  for (const { sql } of readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL("../../drizzle/authfn", import.meta.url))
  })) {
    postgres.sql(databaseName, sql.join("\n"));
  }
  const { adapter, close } = open(postgres.url(databaseName));
  const database = withSignupMarks(adapter, { regionId: "local", isBillingEnabled: async () => true });
  const createUser = (id: string) => {
    const now = new Date();
    return database.create({
      model: "users",
      namespace,
      data: { id, primaryEmail: "retry-account@example.test", metadata: {}, createdAt: now, updatedAt: now }
    });
  };
  const markedUsers = () => postgres.sql(databaseName, "SELECT user_id FROM nucleus_account_widget_tokens");
  try {
    await createUser("test-user");
    expect(markedUsers()).toBe("test-user");
    await expect(createUser("test-duplicate")).rejects.toThrow();
    expect(markedUsers()).toBe("test-user");

    let retries = 0;
    const config = {
      database,
      namespace,
      pluginRuntime: {
        nucleusLifecycle: {
          grantSignupBenefits: async (
            _userId: string, onComplete?: () => Promise<void>, isWaiting?: () => Promise<boolean>
          ) => {
            if (!(await isWaiting?.())) return;
            retries += 1;
            await onComplete?.();
          }
        }
      }
    } as unknown as AuthFnPluginRuntimeContext["config"];
    const signIn = () => nucleusLifecyclePlugin().hooks!.beforeSessionIssue!({ config }, { userId: "test-user" });
    await signIn();
    expect(markedUsers()).toBe("");
    await signIn();
    expect(retries).toBe(1);
  } finally {
    await close();
  }
}, 60_000);
