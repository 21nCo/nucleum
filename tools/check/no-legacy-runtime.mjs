import fs from "node:fs";
import path from "node:path";

const patterns = [
  "@21n/ui/compositions/flux",
  "client/components/flux",
  "\\.\\./flux",
  "components/flux",
  "resourceStores",
  "kv\\.store",
  "ComponentBaseLayer",
  "DexiePersistence",
  "SignalDBPersistence",
  "flux\\."
];

const targets = ["client", "shared", "apps", "services"];
const ignoredDirectories = new Set([
  "build",
  "coverage",
  "dist",
  "node_modules",
  "playwright-report",
  "test-results",
  "tmp"
]);
const privateOutputDirectory = "apps/e2e-playwright/artifacts";
const localEnvironmentFile = /^\.(?:env(?!\.example$)|dev\.vars)(?:\..+)?$/;
const scriptFile = /\.(?:[cm]?[jt]s|[jt]sx|svelte)$/;
const legacyPattern = new RegExp(patterns.join("|"));

/**
 * Tells whether a file name is that of a local environment file. Source code
 * with such a name, as in .env.fixture.ts, is not one.
 */
function isLocalEnvironmentFile(name) {
  return localEnvironmentFile.test(name) && !scriptFile.test(name);
}

/**
 * Lists the regular files below a directory without following symbolic links.
 * Local environment files and the saved output of the Playwright runs are left
 * out: they are not source, git ignores them, and a report would print their
 * secrets or private page content.
 * Throws when a directory is missing or cannot be read.
 */
function collectFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      const ignored =
        entry.name.startsWith(".") ||
        ignoredDirectories.has(entry.name) ||
        file === privateOutputDirectory;
      return ignored ? [] : collectFiles(file);
    }
    return entry.isFile() && !isLocalEnvironmentFile(entry.name) ? [file] : [];
  });
}

/**
 * Lists the files of a source folder. Throws when the folder is a symbolic
 * link, because the check would then read another tree in its place.
 */
function collectSourceFiles(folder) {
  if (fs.lstatSync(folder).isSymbolicLink()) {
    throw new Error(`Source folder is a symbolic link: ${folder}`);
  }
  return collectFiles(folder);
}

const references = [];
for (const file of targets.flatMap(collectSourceFiles)) {
  const source = fs.readFileSync(file, "utf8");
  if (source.includes("\0")) continue;
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (legacyPattern.test(line)) {
      references.push(`${file}:${index + 1}:${line}`);
    }
  }
}

if (references.length > 0) {
  process.stdout.write(`${references.join("\n")}\n`);
  process.stderr.write("Legacy web data runtime references found.\n");
  process.exitCode = 1;
} else {
  process.stdout.write("No legacy web data runtime references found.\n");
}
