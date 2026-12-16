import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { builtinModules } from "node:module";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const isTestSource = (file) =>
  /\.(test|spec|stories)\./.test(file) || file.includes("/tests/");

/** Identifies sources covered by the external test dependency check. */
export const isWorkspaceTestSource = (file) =>
  isTestSource(file) || file.startsWith("tests/");

const vitestSetupFiles = new Set([
  "tests/test.setup.ts",
  "tests/client/setup.ts",
  "tests/integration/setup.ts",
  "tests/server/setup.ts"
]);

/** Identifies setup paths used by the repository's Vitest configurations. */
export const isVitestSetupSource = (file) => vitestSetupFiles.has(file);
const packedSdkImports = new Set([
  "@memotron/sdk",
  "@nucleum/sdk",
  "@pointron/sdk",
  "pointron"
]);
const testBaseline = JSON.parse(
  fs.readFileSync(
    new URL("./test-dependency-baseline.json", import.meta.url),
    "utf8"
  )
);

/** Checks resolved source imports against declarations in their owning workspaces. */
export function checkWorkspaceDependencies(
  edges,
  externalImports = [],
  { workspaceRoot = root, baseline = testBaseline } = {}
) {
  const inherited = new Set(
    baseline.map(([from, to]) => JSON.stringify([from, to]))
  );
  const rootManifest = JSON.parse(
    fs.readFileSync(path.join(workspaceRoot, "package.json"), "utf8")
  );
  const workspacePatterns = rootManifest.workspaces.map(
    (pattern) =>
      new RegExp(
        `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+")}$`
      )
  );
  const manifests = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: workspaceRoot, encoding: "utf8" }
  )
    .split("\0")
    .filter(
      (file) =>
        file.endsWith("/package.json") &&
        !file.includes("node_modules/") &&
        fs.existsSync(path.join(workspaceRoot, file))
    )
    .map((file) => ({
      directory: path.posix.dirname(file),
      ...JSON.parse(fs.readFileSync(path.join(workspaceRoot, file), "utf8"))
    }))
    .filter(
      (manifest) =>
        manifest.name &&
        workspacePatterns.some((pattern) => pattern.test(manifest.directory))
    )
    .sort((a, b) => b.directory.length - a.directory.length);
  const owner = (file) =>
    manifests.find((manifest) => file.startsWith(`${manifest.directory}/`));
  const failures = new Map();
  const testFailures = new Map();
  const seenBaseline = new Set();
  for (const edge of edges) {
    if (edge.appHost && edge.from.startsWith("client/routes/")) continue;
    if (isTestSource(edge.from)) continue;
    const source = owner(edge.from);
    const target = owner(edge.to);
    if (!source || !target || source.name === target.name) continue;
    const declared = {
      ...source.dependencies,
      ...source.devDependencies,
      ...source.peerDependencies,
      ...source.optionalDependencies
    };
    if (!declared[target.name])
      failures.set(`${source.name}:${target.name}`, {
        ...edge,
        reason: `Undeclared workspace dependency: ${source.name} -> ${target.name}`
      });
  }
  for (const edge of externalImports) {
    if (
      edge.to.startsWith(".") ||
      edge.to.startsWith("$") ||
      edge.to.startsWith("/") ||
      edge.to.includes(":") ||
      builtinModules.includes(edge.to)
    )
      continue;
    const source = owner(edge.from);
    const testSource = isWorkspaceTestSource(edge.from);
    if (!source && !testSource) continue;
    if (
      /^packages\/sdk-common\/packed-(?:account-)?sdk\.test\.mjs$/.test(
        edge.from
      ) &&
      packedSdkImports.has(edge.to)
    )
      continue;
    const name = edge.to.startsWith("@")
      ? edge.to.split("/").slice(0, 2).join("/")
      : edge.to.split("/")[0];
    const declared = {
      ...source?.dependencies,
      ...source?.devDependencies,
      ...source?.peerDependencies,
      ...source?.optionalDependencies
    };
    const ownerName = source?.name ?? rootManifest.name;
    if (Object.hasOwn(declared, name) && declared[name]) continue;
    if (
      testSource &&
      rootManifest.devDependencies &&
      Object.hasOwn(rootManifest.devDependencies, name) &&
      rootManifest.devDependencies[name]
    )
      continue;
    const violation = {
      ...edge,
      reason: `Undeclared external dependency: ${ownerName} -> ${name}`
    };
    if (!testSource) {
      failures.set(`${ownerName}:${name}`, violation);
      continue;
    }
    const key = JSON.stringify([edge.from, edge.to]);
    if (inherited.has(key)) seenBaseline.add(key);
    else testFailures.set(key, violation);
  }
  const staleBaseline = baseline
    .filter(([from, to]) => !seenBaseline.has(JSON.stringify([from, to])))
    .map(([from, to]) => ({
      from,
      to,
      reason:
        "Remove this obsolete entry from tools/check/test-dependency-baseline.json"
    }));
  return {
    violations: [
      ...failures.values(),
      ...testFailures.values(),
      ...staleBaseline
    ],
    testCatches: testFailures.size
  };
}
