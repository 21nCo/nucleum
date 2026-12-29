import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(import.meta.url);

/**
 * Builds the app stylesheet in Node so Vite uses Node's built-ins. Returns
 * the CSS declarations indexed by the unescaped utility class name.
 * @returns {Promise<Map<string, Array<{ prop: string, value: string }>>>}
 */
export async function compileAppClassRules() {
  const { stdout } = await promisify(execFile)(process.execPath, [script], {
    timeout: 15_000
  });
  return new Map(JSON.parse(stdout));
}

if (process.argv[1] === script) {
  const { default: tailwindcss } = await import("@tailwindcss/vite");
  const { default: postcss } = await import("postcss");
  const { buildBrowserFixture } = await import("./browser-fixture.mjs");
  const stylesheet = fileURLToPath(new URL("../../client/app.css", import.meta.url));
  const files = {
    "index.html": '<script type="module" src="/main.js"></script>',
    "main.js": 'import "@app-tailwind-css";'
  };
  const output = await buildBrowserFixture("app-css", files, () => ({
    logLevel: "error",
    resolve: { alias: { "@app-tailwind-css": stylesheet } },
    plugins: [tailwindcss()]
  }));
  const css = output.find((item) => item.type === "asset" && item.fileName.endsWith(".css"));
  if (!css) throw new Error("The app stylesheet was not emitted");

  const rules = new Map();
  postcss.parse(css.source.toString()).walkRules((rule) => {
    for (const match of rule.selector.matchAll(/\.((?:\\(?:[\da-f]{1,6}\s?|.)|[\w-])+)/gi)) {
      const name = match[1].replace(/\\(?:([\da-f]{1,6})\s?|(.))/gi, (_, hex, character) =>
        hex ? String.fromCodePoint(parseInt(hex, 16)) : character
      );
      const declarations = rules.get(name) ?? [];
      rule.walkDecls(({ prop, value }) => {
        declarations.push({ prop, value });
      });
      rules.set(name, declarations);
    }
  });
  process.stdout.write(JSON.stringify([...rules]));
}
