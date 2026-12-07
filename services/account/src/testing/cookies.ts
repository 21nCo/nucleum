/** Returns the name-value pairs from a test response's Set-Cookie headers. */
export function cookiePairs(response: Response): string[] {
  return response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]);
}

/** Returns the raw CSRF cookie pair for the SDK and its decoded value for assertions. */
export function csrfFromCookies(cookies: string[], cookiePrefix: string) {
  const name = `${cookiePrefix}.csrf=`;
  const pair = cookies.find((cookie) => cookie.startsWith(name));
  if (!pair) return undefined;
  return { pair, value: decodeURIComponent(pair.slice(name.length)) };
}
