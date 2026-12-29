import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { staticPlugin } from "@nucleum/static/vite-plugin.js";
import fetchJsonPlugin from "./fetch-json-data.js";

/**
 * Plugin pipeline shared by Memotron and Pointron.
 * @param {import("vite").PluginOption[]} platformPlugins
 */
export function productVitePlugins(...platformPlugins) {
  return [
    tailwindcss(),
    ...platformPlugins,
    sveltekit(),
    fetchJsonPlugin("product.json"),
    staticPlugin()
  ];
}
