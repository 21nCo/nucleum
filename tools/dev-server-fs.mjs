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
 * @template {{ server?: { fs?: Record<string, unknown> } }} T
 * @param {T} config
 * @returns {T}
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
