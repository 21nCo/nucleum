import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { svelte, vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import autoprefixer from "autoprefixer";
import { createJiti } from "jiti";
import tailwindcss from "tailwindcss";
import { build } from "vite";
import {
  buildViteAliases,
  loadAliasMap
} from "../../../tools/alias-utils.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

const files = {
  "index.html": `<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Shell fixture</title>
  <body class="cs_tidigit_light_blue bg-bgs1 text-fgs1">
    <div id="app"></div>
    <script type="module" src="/main.js"></script>
  </body>
</html>`,
  "Action.svelte": `
<script>
  let { path } = $props();
</script>

{#if path === "fake-player"}
  <button type="button" style="width: 240px; height: 96px; background: #f59e0b">Fake player</button>
{:else}
  <div style="padding: 24px">Fake content for {path}</div>
{/if}
`,
  "Fixture.svelte": `
<script>
  import { page } from "$app/stores";
  import view from "@21n/ui/environment/view.store";
  import Panel from "@nucleum/shell/paint/Panel.svelte";
  import FullScreenOverlayLayer from "@nucleum/shell/overlays/FullScreenOverlayLayer.svelte";
  import ModalLayer from "@nucleum/shell/overlays/ModalLayer.svelte";
  import modalEvent, { configureOverlayHost, fullScreen, player } from "@nucleum/shell/overlays/modal.store";

  let backCount = $state(0);
  const query = new URLSearchParams(location.search);
  const info = { body: "Fake help text." };
  const panels = {
    plain: { title: "Fake panel" },
    info: { title: "Fake panel", info },
    back: { title: "Fake panel", isShowBackButton: true },
    "back-info": { title: "Fake panel", isShowBackButton: true, info }
  };
  const panel = panels[query.get("panel")];

  const showOverlay = (path) =>
    page.set({ url: new URL("https://shell.test/" + (path ? "?max=true&overlay=" + path : "")) });
  configureOverlayHost({
    onDismiss() {},
    openFullscreen: showOverlay,
    closeFullscreen: () => showOverlay(""),
    resolvePlayer: () => "fake-player"
  });
  const updateView = () => view.refresh(innerWidth, innerHeight);
  updateView();
  showOverlay("");
  window.shell = { fullScreen, modalEvent, player };
</script>

<svelte:window onresize={updateView} />
<div style="height: 100vh">
  {#if panel}
    <Panel {...panel} onBack={() => (backCount += 1)}>
      <a href="#after">After heading</a>
    </Panel>
    <output>Back: {backCount}</output>
  {/if}
</div>
<FullScreenOverlayLayer />
<ModalLayer />
<div id="popovers"></div>
<div id="secondary-popovers"></div>
<div id="tooltips"></div>
`,
  "stores.js": `
import { writable } from "svelte/store";
export const page = writable({ url: new URL("https://shell.test/"), error: null });
`,
  "main.js": `
import { mount } from "svelte";
import "@nucleum/client/app.css";
import { configureActionRenderer } from "@nucleum/shared-state/resources/action-renderer";
import Action from "./Action.svelte";
import Fixture from "./Fixture.svelte";
configureActionRenderer(Action);
mount(Fixture, { target: document.getElementById("app") });
`
};

/**
 * Builds the real panel, modal and full-screen layers with the app's stylesheet.
 * The theme lists its sources under `purge`, which Tailwind prefers to `content`.
 */
export async function buildShellFixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "nucleum-shell-"));
  try {
    const { default: theme } = await createJiti(import.meta.url).import(
      "@21n/theme/tidigit.tailwind.js"
    );
    await symlink(join(repoRoot, "node_modules"), join(root, "node_modules"), "dir");
    for (const [name, source] of Object.entries(files))
      await writeFile(join(root, name), source);
    const { output } = await build({
      root,
      configFile: false,
      envFile: false,
      mode: "production",
      logLevel: "error",
      define: { __HIGHLIGHT_GRAMMAR_ALIASES__: "{}" },
      resolve: {
        alias: [
          {
            find: "$app/stores",
            replacement: join(root, "stores.js")
          },
          {
            find: "$app/navigation",
            replacement: join(repoRoot, "tests/fixtures/sveltekit/navigation.ts")
          },
          ...Object.entries(buildViteAliases(loadAliasMap())).map(
            ([find, replacement]) => ({ find, replacement })
          )
        ]
      },
      css: {
        postcss: {
          plugins: [
            tailwindcss({
              presets: [theme],
              purge: {
                ...theme.purge,
                content: [
                  join(repoRoot, "client/{shell,ui,theme}/**/*.{js,svelte,ts}"),
                  join(root, "index.html")
                ]
              }
            }),
            autoprefixer()
          ]
        }
      },
      plugins: [
        svelte({
          configFile: false,
          preprocess: vitePreprocess({ script: true }),
          compilerOptions: { compatibility: { componentApi: 4 } }
        })
      ],
      build: {
        target: "esnext",
        write: false,
        reportCompressedSize: false,
        chunkSizeWarningLimit: Infinity
      }
    });
    return output;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Opens the built fixture inside the browser without a network listener. */
export async function openShellFixture(page, output, query = "") {
  const byPath = new Map(output.map((item) => [`/${item.fileName}`, item]));
  const types = { css: "text/css", html: "text/html", js: "text/javascript" };
  await page.route("**/*", async (route) => {
    const { hostname, pathname } = new URL(route.request().url());
    const item = hostname === "shell.test" && byPath.get(pathname);
    if (!item) return route.abort();
    await route.fulfill({
      contentType: types[pathname.split(".").pop()],
      body: item.type === "chunk" ? item.code : item.source
    });
  });
  await page.goto(`https://shell.test/index.html${query}`);
}
