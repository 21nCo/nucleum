import crypto from "node:crypto";
import fetch from "node-fetch";
import fs from "fs/promises";
import path from "path";
import { loadEnv, normalizePath } from "vite";

// Path validation utility to prevent directory traversal
/**
 * @param {string} inputPath
 * @param {string} [cwd]
 * @returns {string}
 */
function validatePath(inputPath, cwd = process.cwd()) {
  const normalizedPath = path.normalize(inputPath);

  // Find the project root (lib directory)
  const projectRoot = path.resolve(cwd, "../../");
  const resolvedPath = path.resolve(projectRoot, normalizedPath);

  // Ensure the resolved path is within the project root
  if (
    resolvedPath !== projectRoot &&
    !resolvedPath.startsWith(`${projectRoot}${path.sep}`)
  ) {
    throw new Error(`Path traversal attempt detected: ${inputPath}`);
  }

  return resolvedPath;
}

/**
 * Classifies the JSON import modes this plugin owns, ignoring Vite's internal
 * import and cache-busting parameters.
 * @param {string} id
 */
function importMode(id) {
  const query = id.indexOf("?");
  if (query === -1) return "json";
  const mode = id
    .slice(query + 1)
    .split("&")
    .filter((part) => part && !/^(?:import=?|t=\d{13}|v=[\da-f]+)$/i.test(part))
    .sort((left, right) => left.localeCompare(right, "en"))
    .join("&");
  switch (mode) {
    case "": return "json";
    case "raw": return "raw";
    case "url":
    case "no-inline&url": return "url";
    case "inline&url": return "url&inline";
    default: return undefined;
  }
}

/** @param {string} value */
function jsString(value) {
  return JSON.stringify(value)
    .replaceAll("\u2028", String.raw`\u2028`)
    .replaceAll("\u2029", String.raw`\u2029`);
}

/**
 * Vite plugin that fetches JSON data during build and serves each Vite server's
 * own fetched JSON through a virtual module so concurrent app dev servers do
 * not overwrite each other's metadata.
 * Built `?url` imports return Vite's own asset placeholder, so Vite applies
 * `base` and `experimental.renderBuiltUrl` as it does for ordinary assets.
 * @param {string} outputPath - Path where the JSON file will be saved
 * @returns {import('vite').Plugin}
 */
export default function fetchJsonPlugin(outputPath) {
  let url = "";
  let fullOutputPath = validatePath(outputPath);
  let isBuild = false;
  let originalFileName = "";
  let devAssetPath = "";
  let devAssetUrl = "";
  /** @type {string | null} */
  let serializedData = null;
  /** @type {Promise<string> | null} */
  let fetchPromise = null;
  const normalizedOutput = path
    .normalize(outputPath)
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
  const virtualId = `\0virtual:fetch-json-data:${normalizedOutput}.js`;

  async function ensureFetched() {
    if (serializedData !== null) {
      return serializedData;
    }
    if (!fetchPromise) {
      fetchPromise = (async () => {
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(
            `HTTP Error: ${response.status} ${response.statusText}`
          );
        }

        /** @type {unknown} */
        const data = await response.json();
        const serialized = JSON.stringify(data, null, 2);
        serializedData = serialized;
        return serialized;
      })();
    }
    try {
      return await fetchPromise;
    } catch (error) {
      fetchPromise = null;
      throw error;
    }
  }

  /** @type {import('vite').Plugin} */
  const plugin = {
    name: "vite-plugin-fetch-json",
    enforce: "pre",
    /**
     * @param {import("vite").ResolvedConfig} config
     * @returns {void}
     */
    configResolved(config) {
      const envDir = config.root || process.cwd();
      fullOutputPath = validatePath(outputPath, envDir);
      const env = loadEnv(config.mode, envDir, "");
      const baseUrl = env.VITE_STATIC_URL || "https://cms-cdn.21n.dev";
      const envMode = env.VITE_ENV || "live";
      const product = env.VITE_PRODUCT || "nucleum";
      url = `${baseUrl}/${product}/${envMode}.json`;
      isBuild = config.command === "build";
      originalFileName = normalizePath(path.relative(config.root, fullOutputPath));
      devAssetPath = `${config.base}@fetch-json-data/${encodeURIComponent(normalizedOutput)}`;
      devAssetUrl = `${config.server.origin ?? ""}${devAssetPath}`;
      serializedData = null;
      fetchPromise = null;

      console.log({
        at: "fetchJsonPlugin",
        url,
        mode: config.mode
      });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split("?", 1)[0];
        if (pathname !== devAssetPath || !["GET", "HEAD"].includes(request.method ?? "")) {
          return next();
        }
        void ensureFetched().then((serialized) => {
          response.setHeader("content-type", "application/json; charset=utf-8");
          response.setHeader("cache-control", "no-cache");
          response.end(request.method === "HEAD" ? undefined : serialized);
        }, next);
      });
    },
    async buildStart() {
      console.log("Fetching JSON from:", url);
      try {
        const serialized = await ensureFetched();

        // Use validated path to prevent directory traversal
        const tempPath = `${fullOutputPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
        try {
          await fs.writeFile(tempPath, serialized);
          await fs.rename(tempPath, fullOutputPath);
        } catch (writeError) {
          await fs.rm(tempPath, { force: true }).catch(() => {});
          throw writeError;
        }

        console.log("JSON file saved to:", fullOutputPath);
      } catch (error) {
        console.error("Error fetching or saving JSON:", error);
        throw error;
      }
    },
    resolveId(source, importer) {
      const mode = importMode(source);
      if (mode === undefined) return null;
      const cleanSource = source.split("?", 1)[0];
      if (
        cleanSource === `$lib/${normalizedOutput}` ||
        (path.isAbsolute(cleanSource) && path.resolve(cleanSource) === fullOutputPath) ||
        (importer !== undefined &&
          (cleanSource.startsWith("./") || cleanSource.startsWith("../")) &&
          path.resolve(path.dirname(importer.split("?", 1)[0]), cleanSource) === fullOutputPath)
      ) {
        return mode === "json" ? virtualId : `${virtualId}?${mode}`;
      }
      return null;
    },
    async load(id) {
      if (id.split("?", 1)[0] !== virtualId) return null;
      const mode = importMode(id);
      if (mode === undefined) return null;
      if (mode === "url" && !isBuild) return `export default ${jsString(devAssetUrl)};`;
      const serialized = await ensureFetched();
      if (mode === "raw") return `export default ${jsString(serialized)};`;
      if (mode === "url&inline") {
        const dataUrl = `data:application/json;base64,${Buffer.from(serialized).toString("base64")}`;
        return `export default ${jsString(dataUrl)};`;
      }
      if (mode === "url") {
        const reference = this.emitFile({
          type: "asset",
          name: path.basename(outputPath),
          originalFileName,
          source: serialized
        });
        const placeholder = `__VITE_ASSET__${reference}__`;
        return `export default ${jsString(placeholder)};`;
      }
      return `export default JSON.parse(${jsString(serialized)});`;
    }
  };
  return plugin;
}
