import { readdir, readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import path from "node:path";

const assetRoot = path.resolve("apps/nucleus/build/_app/immutable");
const budget = 10 * 1024 * 1024;
let bytes = 0;
let files = 0;

for (const file of await readdir(assetRoot, { recursive: true, withFileTypes: true })) {
  if (!file.isFile() || !file.name.endsWith(".js")) continue;
  bytes += gzipSync(await readFile(path.join(file.parentPath, file.name))).byteLength;
  files++;
}

if (!files) throw new Error("No built JavaScript assets found");
console.log(`Web bundle: ${bytes} gzip bytes across ${files} JavaScript files (provisional total budget ${budget} bytes)`);
if (bytes > budget) process.exitCode = 1;
