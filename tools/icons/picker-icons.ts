/**
 * Builds the icon picker's Phosphor data from `@iconify/json` (icon bodies)
 * and `@phosphor-icons/core` (categories and search tags).
 *
 * Output, under client/ui/elements/avatarPicker/phosphor/:
 * - catalog.json: every icon's name, categories and tags, loaded when the
 *   picker opens.
 * - <weight>/<letter>.json: icon bodies per weight, split by the name's first
 *   letter so rendering one avatar loads one small chunk.
 *
 * Superfunctions IconFn cannot build this yet (it needs explicit icon lists
 * and has no chunked data or catalog target; tracked upstream in ICON-38),
 * so this stays next to bundle.ts until it can. The move is TIDY-962.
 *
 * Run `npm run icons:picker` to write the files, or with `--check` to fail
 * when the committed files differ from what the installed packages produce.
 */
import { icons as phosphorCatalog } from "@phosphor-icons/core";
import { locate } from "@iconify/json";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PHOSPHOR_PICKER_WEIGHTS,
  phosphorChunkKey
} from "../../client/ui/elements/avatarPicker/phosphor-data";

const outDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../client/ui/elements/avatarPicker/phosphor"
);

type IconifySet = {
  icons: Record<string, { body: string }>;
  info?: { version?: string };
};

/** Returns every output file's relative path and contents. */
async function buildFiles(): Promise<Map<string, string>> {
  const set = JSON.parse(await readFile(locate("ph"), "utf8")) as IconifySet;
  const files = new Map<string, string>();

  const categories = [
    ...new Set(phosphorCatalog.flatMap((icon) => icon.categories as string[]))
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const entries = phosphorCatalog
    .filter((icon) =>
      PHOSPHOR_PICKER_WEIGHTS.every((weight) =>
        Boolean(set.icons[weight === "regular" ? icon.name : `${icon.name}-${weight}`])
      )
    )
    .map((icon) => [
      icon.name,
      (icon.categories as string[]).map((category) => categories.indexOf(category)),
      icon.tags.filter((tag) => !tag.startsWith("*")).join(" ")
    ]);
  files.set(
    "catalog.json",
    JSON.stringify({ version: set.info?.version, categories, icons: entries })
  );

  for (const weight of PHOSPHOR_PICKER_WEIGHTS) {
    const chunks = new Map<string, Record<string, string>>();
    for (const [name] of entries as [string][]) {
      const key = phosphorChunkKey(name);
      const body =
        set.icons[weight === "regular" ? name : `${name}-${weight}`].body;
      const chunk = chunks.get(key) ?? {};
      chunk[name] = body;
      chunks.set(key, chunk);
    }
    for (const [key, chunk] of chunks) {
      files.set(`${weight}/${key}.json`, JSON.stringify(chunk));
    }
  }
  return files;
}

async function listExisting(dir: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await listExisting(path.join(dir, entry.name), relative)));
    } else {
      found.push(relative);
    }
  }
  return found;
}

async function main() {
  const isCheck = process.argv.includes("--check");
  const files = await buildFiles();
  const existing = new Set(await listExisting(outDir));

  if (isCheck) {
    const stale: string[] = [];
    for (const [file, contents] of files) {
      const current = existing.has(file)
        ? await readFile(path.join(outDir, file), "utf8")
        : undefined;
      if (current !== contents) stale.push(file);
      existing.delete(file);
    }
    stale.push(...existing);
    if (stale.length) {
      console.error(
        `Picker icon data is out of date (${stale.length} files). Run npm run icons:picker.`
      );
      process.exit(1);
    }
    console.log(`Picker icon data is up to date (${files.size} files).`);
    return;
  }

  await rm(outDir, { recursive: true, force: true });
  for (const [file, contents] of files) {
    const target = path.join(outDir, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  console.log(`Wrote ${files.size} picker icon files to ${outDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
