/** Returns the name-value pairs from a test response's Set-Cookie headers. */
export function cookiePairs(response: Response): string[] {
  return response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]);
}
