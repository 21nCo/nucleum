const MEMOTRON_APP_ORIGINS: readonly string[] = [
  "https://web.memotron.app",
  "https://pre.memotron.app",
  "https://memotron.21n.dev",
  "https://local.memotron.app",
  "https://local.memotron.app:8443"
];

/**
 * Whether a page origin may hand its sign-in to the extension: an exact
 * Memotron web app origin, or the exact origin of the app URL the extension
 * was built with (the page it opens for sign-in).
 */
export function isSignInOrigin(origin: string): boolean {
  return (
    MEMOTRON_APP_ORIGINS.includes(origin) || origin === configuredAppOrigin()
  );
}

/**
 * Reads the build's app URL as plain `process.env.<name>`: the extension
 * bundler inlines only that form, not `process.env?.<name>`.
 */
function configuredAppOrigin(): string | undefined {
  const appUrl =
    typeof process !== "undefined"
      ? process.env.PLASMO_PUBLIC_APP_URL
      : undefined;
  if (!appUrl) return undefined;
  try {
    const { protocol, origin } = new URL(appUrl);
    return protocol === "https:" || protocol === "http:" ? origin : undefined;
  } catch {
    return undefined;
  }
}
