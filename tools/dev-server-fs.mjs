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
