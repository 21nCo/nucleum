import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { build } from "vite";

const nodeModules = fileURLToPath(new URL("../../../../../node_modules", import.meta.url));
const html = `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Text button fixture</title>
  <style>
    .sign-in {
      background: #4f46e5;
      border: 1px solid transparent;
      border-radius: 6px;
      color: white;
      display: block;
      font: 500 14px system-ui;
      padding: 12px 16px;
      width: min(100%, 400px);
    }
    .sign-in:focus-visible { outline: 2px solid #6366f1; outline-offset: 2px; }
    .sign-in:disabled { opacity: 0.6; }
  </style>
  <div id="app"></div>
  <script type="module" src="/main.js"></script>
</html>`;

/** Build equivalent client-only pages and return their in-memory Vite artifacts. */
export async function buildTextButtonFixtures() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "nucleum-text-button-"));
  try {
    await Promise.all([
      symlink(nodeModules, join(root, "node_modules"), "dir"),
      writeFile(join(root, "index.html"), html),
      writeFile(join(root, "main.js"), `
        import { mount } from "svelte";
        import Fixture from "./Fixture.svelte";
        mount(Fixture, { target: document.getElementById("app") });
      `)
    ]);

    const fixtures = {};
    for (const variant of ["native", "kit"]) {
      const kit = variant === "kit";
      const button = (label, attributes) => kit
        ? `<TextButton label="${label}" ${attributes} />`
        : `<button type="button" ${attributes}>${label}</button>`;
      await writeFile(join(root, "Fixture.svelte"), `
        <script>
          ${kit ? 'import TextButton from "@21n/ui/elements/button/TextButton.svelte";' : ""}
          let activations = $state(0);
          const activate = () => { activations += 1; };
        </script>
        <form>
          ${button("Sign in", 'class="sign-in" onclick={activate}')}
          ${button("Signing in", 'class="sign-in" onclick={activate} disabled')}
          <a href="#result">Result</a>
          <output id="result">Activations: {activations}</output>
        </form>
      `);
      const { output } = await build({
        root,
        configFile: false,
        envFile: false,
        mode: "production",
        logLevel: "warn",
        plugins: [svelte({ configFile: false, emitCss: false })],
        build: { write: false, reportCompressedSize: false }
      });
      fixtures[variant] = output;
    }
    return fixtures;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
