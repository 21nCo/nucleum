/**
 * Files no app dev server may serve: Vite's default `server.fs.deny` entries,
 * the package-manager credential and private-key files newer Vite versions
 * also deny, the Iterbar store, whose feedback and daemon token live in `.iterbar/`,
 * and the local Postgres data in `.local-postgres/`. Both folders are at the
 * repository root, where any app's dev server can read the workspace.
 */
export const devServerFsDeny = [
  ".env",
  ".env.*",
  "*.{crt,pem}",
  "*.{key,p12,pfx,cer,der}",
  ".npmrc",
  ".yarnrc.yml",
  "**/.git/**",
  "**/.iterbar/**",
  "**/.local-postgres/**"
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
