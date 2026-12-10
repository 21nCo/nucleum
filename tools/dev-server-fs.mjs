/**
 * Files no app dev server may serve: Vite's default `server.fs.deny` entries
 * plus the Iterbar store, whose feedback and daemon token live in `.iterbar/`
 * at the repository root while any app's dev server can read the workspace.
 */
export const devServerFsDeny = [
  ".env",
  ".env.*",
  "*.{crt,pem}",
  "**/.git/**",
  "**/.iterbar/**"
];

/**
 * Storybook `viteFinal` hook that restores `devServerFsDeny`: the Storybook
 * Vite builder replaces the app's `server` settings, dropping `fs.deny`.
 *
 * @param {import("vite").InlineConfig} config
 * @returns {import("vite").InlineConfig}
 */
export function withDevServerFsDeny(config) {
  return {
    ...config,
    server: {
      ...config.server,
      fs: { ...config.server?.fs, deny: devServerFsDeny }
    }
  };
}
