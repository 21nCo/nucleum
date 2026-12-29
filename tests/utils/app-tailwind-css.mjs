import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import postcss from "postcss";
import { buildBrowserFixture } from "./browser-fixture.mjs";

const stylesheet = fileURLToPath(new URL("../../client/app.css", import.meta.url));
const files = {
  "index.html": '<script type="module" src="/main.js"></script>',
  "main.js": 'import "@app-tailwind-css";'
};

/** Builds the app stylesheet with its own sources and indexes rules by class. */
export async function compileAppClassRules() {
  const output = await buildBrowserFixture("app-css", files, () => ({
    logLevel: "error",
    resolve: { alias: { "@app-tailwind-css": stylesheet } },
    plugins: [tailwindcss()]
  }));
  const css = output.find((item) => item.type === "asset" && item.fileName.endsWith(".css"));
  if (!css) throw new Error("The app stylesheet was not emitted");

  const rules = new Map();
  postcss.parse(css.source.toString()).walkRules((rule) => {
    const match = /^\.((?:\\(?:[\da-f]{1,6}\s?|.)|[\w-])+)/i.exec(rule.selector);
    if (!match) return;
    const name = match[1].replace(/\\(?:([\da-f]{1,6})\s?|(.))/gi, (_, hex, character) =>
      hex ? String.fromCodePoint(parseInt(hex, 16)) : character
    );
    rules.set(name, [...(rules.get(name) ?? []), rule]);
  });
  return rules;
}
