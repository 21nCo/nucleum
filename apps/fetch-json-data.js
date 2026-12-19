import crypto from "node:crypto";
import fetch from "node-fetch";
import fs from "fs/promises";
import path from "path";
import { loadEnv } from "vite";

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
 * Vite plugin that fetches JSON data during build and serves each Vite server's
 * own fetched JSON through a virtual module so concurrent app dev servers do
 * not overwrite each other's metadata.
 * @param {string} outputPath - Path where the JSON file will be saved
 * @returns {import('vite').Plugin}
 */
export default function fetchJsonPlugin(outputPath) {
  // Initialize variables outside the plugin scope but within the function closure
  let url = "";
  let fullOutputPath = validatePath(outputPath);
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

  return {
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
      serializedData = null;
      fetchPromise = null;

      console.log({
        at: "fetchJsonPlugin",
        url,
        mode: config.mode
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
      const cleanSource = source.split("?")[0];
      if (cleanSource === `$lib/${normalizedOutput}`) {
        return virtualId;
      }
      if (
        path.isAbsolute(cleanSource) &&
        path.resolve(cleanSource) === fullOutputPath
      ) {
        return virtualId;
      }
      if (
        importer &&
        (cleanSource.startsWith("./") || cleanSource.startsWith("../")) &&
        path.resolve(path.dirname(importer.split("?")[0]), cleanSource) ===
          fullOutputPath
      ) {
        return virtualId;
      }
      return null;
    },
    async load(id) {
      if (id !== virtualId) {
        return null;
      }
      const serialized = await ensureFetched();
      return `export default ${serialized};`;
    }
  };
}
