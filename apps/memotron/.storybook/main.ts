import type { StorybookConfig } from "@storybook/sveltekit";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { withDevServerFsDeny } from "../../../tools/dev-server-fs.mjs";

const require = createRequire(import.meta.url);
function getAbsolutePath(value: string) {
  return dirname(require.resolve(join(value, "package.json")));
}

const config: StorybookConfig = {
  stories: ["../../../client/**/*.stories.@(ts|svelte)"],
  addons: [
    getAbsolutePath("@storybook/addon-links"),
    getAbsolutePath("@storybook/addon-a11y"),
    getAbsolutePath("@storybook/addon-coverage")
  ],
  framework: {
    name: getAbsolutePath("@storybook/sveltekit"),
    options: {}
  },
  docs: {
    autodocs: false
  },
  viteFinal: withDevServerFsDeny
};

export default config;
