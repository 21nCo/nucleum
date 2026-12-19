import { oauth, processOAuthRedirection } from "./oauth";
import { buildOAuthRedirectResponse } from "./oauth-redirect";

export async function handleOauth(body: any) {
  return oauth(body);
}

/**
 * Rejects the retired Apple callback and handles redirects for other legacy providers.
 * @param body
 * @param provider
 * @param endpoint the API host that received the callback
 * @returns
 */
export async function handleOAuthRedirection(
  body: any,
  provider: string,
  endpoint: string
) {
  if (provider === "apple") {
    return {
      statusCode: 410,
      headers: { "Content-Type": "text/plain" },
      body: "Apple OAuth callback has been retired"
    };
  }
  return buildOAuthRedirectResponse(
    body,
    provider,
    endpoint,
    processOAuthRedirection
  );
}
