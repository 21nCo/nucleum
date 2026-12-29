import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { renderSchemesCss } from "./scheme-variables.js";

const target = fileURLToPath(
  new URL("./generated/schemes.css", import.meta.url)
);
const css = renderSchemesCss();

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT")
      throw error;
  }
  if (current !== css) {
    console.error(
      "client/theme/generated/schemes.css is out of date. Run: npm --workspace @21n/theme run generate"
    );
    process.exit(1);
  }
} else {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, css);
}
