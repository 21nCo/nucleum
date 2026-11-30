import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import postgres from "postgres";
import config from "../drizzle.authfn.config";

/**
 * Applies the AuthFn migration history (`drizzle-kit migrate` with
 * `drizzle.authfn.config.ts`) while holding a Postgres advisory lock, so runs
 * against one database apply the history one at a time. drizzle reads its
 * journal before it opens the migration transaction, so two unserialized runs
 * would both apply every pending migration and race on the catalog. The lock
 * connection is built the way drizzle-kit builds its own (postgres.js, same
 * credentials and TLS rules), and closing it releases the lock.
 */
const serviceDir = path.resolve(import.meta.dirname, "..");
const lockKey = "nucleus_account authfn migrations";
const credentials = (config as { dbCredentials: { url: string } | Record<string, unknown> }).dbCredentials;
const sql =
  "url" in credentials && typeof credentials.url === "string"
    ? postgres(credentials.url, { max: 1, onnotice: () => undefined })
    : postgres({ ...credentials, max: 1, onnotice: () => undefined });

try {
  await sql`SELECT pg_advisory_lock(hashtext(${lockKey}))`;
  process.exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn("drizzle-kit", ["migrate", "--config", "./drizzle.authfn.config.ts"], {
      cwd: serviceDir,
      stdio: "inherit",
      shell: process.platform === "win32"
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
} finally {
  await sql.end();
}
