import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const nodeModules = fileURLToPath(new URL("../../node_modules", import.meta.url));
const contentTypes = { css: "text/css", html: "text/html", js: "text/javascript" };

/**
 * Builds `files` as a page in a temporary folder and returns its in-memory Vite artifacts.
 * `configure` receives the folder and returns the Vite options that belong to the fixture.
 */
export async function buildBrowserFixture(name, files, configure) {
  const root = await mkdtemp(join(await realpath(tmpdir()), `nucleum-${name}-`));
  try {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(nodeModules, join(root, "node_modules"), linkType);
    for (const [file, source] of Object.entries(files))
      await writeFile(join(root, file), source);
    const config = configure(root);
    const { output } = await build({
      root,
      configFile: false,
      envFile: false,
      mode: "production",
      ...config,
      build: { ...config.build, write: false, reportCompressedSize: false }
    });
    return output;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Opens the built page at `origin` inside the browser without a network listener. */
export async function openBrowserFixture(page, origin, output, query = "") {
  const byPath = new Map(output.map((item) => [`/${item.fileName}`, item]));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const item = url.origin === origin && byPath.get(url.pathname);
    if (!item) return route.abort();
    await route.fulfill({
      contentType: contentTypes[url.pathname.split(".").pop()],
      body: item.type === "chunk" ? item.code : item.source
    });
  });
  await page.goto(`${origin}/index.html${query}`);
}
