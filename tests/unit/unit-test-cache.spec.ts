import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

type DryRun = {
  tasks: { taskId: string; resolvedTaskDefinition: { cache: boolean } }[];
};

const root = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Runs the native binary, not turbo/bin/turbo: that launcher starts it as a
 * child process, which would outlive the launcher when the timeout kills it.
 * Like the launcher, it prefers TURBO_BINARY_PATH over the installed binary.
 */
function turboBinary() {
  const override = process.env.TURBO_BINARY_PATH;
  if (override) return override;
  const os = process.platform === "win32" ? "windows" : process.platform;
  const arch = process.arch === "x64" ? "64" : process.arch;
  const file = os === "windows" ? "turbo.exe" : "turbo";
  const turboPackage = join(root, "node_modules/turbo/package.json");
  return createRequire(turboPackage).resolve(
    `@turbo/${os}-${arch}/bin/${file}`
  );
}

it("never answers the unit test task from a saved result", () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "unit-test-cache-"));
  try {
    const output = execFileSync(
      turboBinary(),
      [
        "run",
        "test",
        "--filter=@nucleum/tests",
        "--dry=json",
        `--cache-dir=${cacheDir}`
      ],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 20_000,
        killSignal: "SIGKILL"
      }
    );
    const { tasks } = JSON.parse(output) as DryRun;
    const task = tasks.find(({ taskId }) => taskId === "@nucleum/tests#test");
    expect(task?.resolvedTaskDefinition.cache).toBe(false);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
}, 30_000);
