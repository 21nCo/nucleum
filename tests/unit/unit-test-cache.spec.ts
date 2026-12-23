import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

type DryRun = {
  tasks: { taskId: string; resolvedTaskDefinition: { cache: boolean } }[];
};

const root = fileURLToPath(new URL("../../", import.meta.url));

it("never answers the unit test task from a saved result", () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "unit-test-cache-"));
  try {
    const output = execFileSync(
      process.execPath,
      [
        join(root, "node_modules/turbo/bin/turbo"),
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
