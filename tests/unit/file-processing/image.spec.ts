import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dockerfile = fs.readFileSync(
  path.resolve(__dirname, "../../../services/file-processing/Dockerfile"),
  "utf8"
);
const FILEFN_PACKAGES = ["server", "processing"];

/** Shell steps of the RUN instruction that installs the published FileFn packages, without its `npm install`. */
function fileFnInstallSteps(): string[] {
  const instruction = dockerfile
    .replace(/\\\n/g, " ")
    .split("\n")
    .find((line) => line.startsWith("RUN ") && line.includes("@filefn/server@"));
  expect(instruction, "RUN instruction installing @filefn/server").toBeDefined();
  return instruction!
    .slice("RUN ".length)
    .split("&&")
    .map((step) => step.trim())
    .filter((step) => !step.startsWith("npm "));
}

function writeVersion(directory: string, version: string): void {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ version }));
}

describe("file-processing image", () => {
  it.each(["a workspace link", "a real directory"])(
    "points the job server's @filefn packages at the installed releases when the base image holds %s",
    (baseLayout) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "filefn-image-"));
      try {
        for (const name of FILEFN_PACKAGES) {
          writeVersion(path.join(root, "app/nucleum/node_modules/@filefn", name), "installed");
          const inherited = path.join(root, "app/node_modules/@filefn", name);
          if (baseLayout === "a real directory") {
            writeVersion(inherited, "base");
          } else {
            const workspace = path.join(root, "app/packages", name);
            writeVersion(workspace, "base");
            fs.mkdirSync(path.dirname(inherited), { recursive: true });
            fs.symlinkSync(workspace, inherited);
          }
        }
        const script = fileFnInstallSteps()
          .join(" && ")
          .replace(/(^|\s)\/app\//g, `$1${root}/app/`);
        const result = spawnSync("sh", ["-c", script], { encoding: "utf8" });
        expect(result.status, `${script}\n${result.stderr}`).toBe(0);
        for (const name of FILEFN_PACKAGES) {
          const manifest = path.join(root, "app/node_modules/@filefn", name, "package.json");
          expect(JSON.parse(fs.readFileSync(manifest, "utf8")).version, name).toBe("installed");
        }
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  );
});
