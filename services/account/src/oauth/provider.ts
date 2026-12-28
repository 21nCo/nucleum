import {
  authFnOAuthProviderPlugin,
  OAUTH_METADATA_PATH,
  type OAuthProviderPluginRuntimeConfig
} from '@authfn/oauth-provider';
import { interfaceApps, interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';

/** The canonical audience of both interfaces for an app, independent of the serving region. */
export function appOAuthResource(app: InterfaceApp): string {
  return `https://mcp.${app}.app${interfaceContract[app].mcpPath}`;
}

/** Mounts the provider while withholding discovery until browser sign-in is available. */
export function createAccountOAuthProviderPlugin() {
  const provider = authFnOAuthProviderPlugin();
  return {
    ...provider,
    routes: (context: Parameters<NonNullable<typeof provider.routes>>[0]) =>
      provider.routes!(context).filter(({ path }) => path !== OAUTH_METADATA_PATH)
  };
}

/** The first-party OAuth client that remembers consent separately for each app. */
export const rhombusOAuthClient = {
  clientId: 'rhombus',
  name: 'Rhombus',
  redirectUris: ['https://rhombus.bot/oauth/callback'],
  trusted: true
};

/** OAuth resources and clients for the regional account server. */
export function accountOAuthProviderRuntime(): OAuthProviderPluginRuntimeConfig {
  return {
    clients: [rhombusOAuthClient],
    resources: interfaceApps.map((app) => ({
      resource: appOAuthResource(app),
      scopes: Object.values(interfaceContract[app].scopes)
    })),
    loginRequired: () => new Response(null, { status: 401 }),
    consent: () => new Response(null, { status: 403 })
  };
}
