import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { devServerFsDeny } from "../../tools/dev-server-fs.mjs";

export default defineConfig({
  plugins: [sveltekit()],
  server: {
    fs: {
      deny: devServerFsDeny
    }
  },
  optimizeDeps: {
    esbuildOptions: {
      target: "esnext"
    }
  },
  esbuild: {
    supported: {
      "top-level-await": true
    }
  }
});
