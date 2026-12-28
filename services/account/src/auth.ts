import {
  authfn,
  type AuthFnConfig,
  type AuthFnDeliveryMessageResolver,
  type AuthFnDeliveryProvider,
  type AuthFnEvent,
  type AuthFnRateLimitConfig,
  type AuthFnServer,
  type AuthFnServerConfig
} from "authfn";
import {
  authFnMultiRegionEnvironment,
  type AuthFnMultiRegionRegionConfig
} from "@authfn/multi-region";
import {
  createAppleClientSecretResolver,
  type AuthFnSocialProviderConfig,
  type OAuthTokenExchangeDiagnostic,
  type SocialOAuthPluginRuntimeConfig
} from "@authfn/social-oauth";
import type { TwoFactorPluginRuntimeConfig } from "@authfn/two-factor";
import type { Adapter, ConditionalKVStoreAdapter, RuntimeStores } from "@superfunctions/db";
import type { SuperfunctionObservability } from "@superfunctions/observability";
import { resolveAccountAuthNamespace } from "./auth/constants.js";
import { readCsv } from "./auth/csv.js";
import { sendAccountDebugLog } from "./debug-sink.js";
import { createAccountAuthPlugins } from "./auth/plugins.js";
import { mayEnrollAuthenticator } from "./auth/totp-enrollment.js";
import { ACCOUNT_TOTP_KEY_REF } from "./auth/totp-key.js";
import {
  createAccountCredentialPlacementIndex,
  createAccountPlacementDirectory,
  identityKeyForUserId,
  resolveAccountCredentialPlacementIndexId
} from "./lookup/placements.js";
import {
  trackSignupRequests,
  withSignupMarks,
  type NucleusLifecycleRuntimeConfig,
  type SignupMarksInput
} from "./plugins/nucleus-lifecycle.js";
import { bootstrapRegionIds } from "./regions.js";
import { accountScopeRegistry } from "./datafn/app-scopes.js";
import { accountOAuthProviderRuntime } from "./oauth/provider.js";
import type { OAuthProviderPluginRuntimeConfig } from "@authfn/oauth-provider";

/**
 * Social providers whose sign-in may attach to an existing account that has
 * the same verified email.
 *
 * Apple is left out. The account service runs `@authfn/social-oauth` 0.2.2 or
 * later, which takes the Apple email and its verified flag only from the
 * verified identity token (earlier releases trusted an unsigned email in the
 * Apple callback request), so adding Apple here is now a product decision
 * rather than a security fix. Apple IDs already linked to an account keep
 * signing in; an Apple sign-in whose email belongs to an existing account is
 * refused instead of linked.
 */
export const OAUTH_EMAIL_LINKING_PROVIDERS = ["google"] as const;

/**
 * Social provider configuration the account service accepts, by provider.
 */
export type AccountOAuthProviders = Partial<
  Record<"google" | "apple", AuthFnSocialProviderConfig | undefined>
>;

/**
 * Turns off linking by verified email on every provider that
 * OAUTH_EMAIL_LINKING_PROVIDERS leaves out. A provider's own
 * `linkByVerifiedEmail` setting takes precedence over the account linking
 * policy, so this keeps a provider configuration from turning it back on.
 */
export function withOAuthEmailLinkingPolicy(
  providers: AccountOAuthProviders
): AccountOAuthProviders {
  const allowed: readonly string[] = OAUTH_EMAIL_LINKING_PROVIDERS;
  return Object.fromEntries(
    Object.entries(providers).map(([providerId, provider]) => [
      providerId,
      provider && !allowed.includes(providerId)
        ? { ...provider, linkByVerifiedEmail: false }
        : provider
    ])
  ) as AccountOAuthProviders;
}

export interface CreateAccountAuthInput {
  database: Adapter;
  /** Region of this service, recorded in the identity placements it writes. */
  regionId: string;
  stores: RuntimeStores;
  delivery: AuthFnDeliveryProvider;
  deliveryMessage?: AuthFnDeliveryMessageResolver;
  regions?: AuthFnMultiRegionRegionConfig[];
  regionLookupStore?: ConditionalKVStoreAdapter;
  oauthProviders?: AccountOAuthProviders;
  oauthPlugin?: Omit<SocialOAuthPluginRuntimeConfig, "providers">;
  /** Supplies provider clients and page handlers in in-process test harnesses. */
  oauthProvider?: OAuthProviderPluginRuntimeConfig;
  /** Resolves the key used to encrypt and decrypt TOTP enrollment secrets. */
  twoFactorKeyResolver?: TwoFactorPluginRuntimeConfig["encryptionKeyResolver"];
  rateLimit?: AuthFnRateLimitConfig;
  observability?: SuperfunctionObservability<AuthFnEvent>;
  /** Runtime lifecycle hooks; a throwing `before` hook refuses the operation. */
  hooks?: AuthFnServerConfig["hooks"];
  /** Gives a new user the signup trial and discount; without it, neither is given. */
  grantSignupBenefits?: NucleusLifecycleRuntimeConfig["grantSignupBenefits"];
  /** Whether billing is switched on, so that a new user waits for the signup benefits. */
  isBillingEnabled?: SignupMarksInput["isBillingEnabled"];
}

/**
 * Creates the account-service AuthFn app definition for codegen and runtime use.
 */
export function accountAuthfn(
  regions: AuthFnMultiRegionRegionConfig[] = resolveRegions()
) {
  const defaultRegion = regions[0];
  const config = {
    namespace: resolveAccountAuthNamespace(),
    basePath: "/auth",
    cookie: {
      prefix: process.env.AUTHFN_COOKIE_PREFIX ?? "nucleus",
      sameSite: "lax",
      secure: resolveCookieSecure(defaultRegion.authority)
    },
    accountLinking: {
      oauthByVerifiedEmail: {
        providers: [...OAUTH_EMAIL_LINKING_PROVIDERS],
        requireExistingEmailVerified: true,
        requireProviderEmailVerified: true
      },
      otpSignUpExistingUser: true,
      passwordForAuthenticatedUser: {
        requireExistingEmailVerified: true
      }
    },
    plugins: createAccountAuthPlugins({
      regionIds: bootstrapRegionIds(regions.map((region) => region.regionId))
    }),
    scopes: accountScopeRegistry,
    openApi: {
      title: "Nucleus Account API",
      version: "2026-04-24"
    }
  } satisfies AuthFnConfig<ReturnType<typeof createAccountAuthPlugins>>;

  return authfn(config);
}

export type AccountAuthApp = ReturnType<typeof accountAuthfn>;

export function createAccountAuth(input: CreateAccountAuthInput): AuthFnServer {
  const regions = input.regions ?? resolveRegions();
  const defaultRegion = regions[0];
  const oauthProviders = withOAuthEmailLinkingPolicy(
    input.oauthProviders ?? resolveOAuthProviders()
  );
  const placementDirectory = input.regionLookupStore
    ? createAccountPlacementDirectory(input.regionLookupStore)
    : undefined;
  const credentialPlacement = input.regionLookupStore
    ? {
        index: createAccountCredentialPlacementIndex(input.regionLookupStore),
        identityKeyForUserId,
        indexId: resolveAccountCredentialPlacementIndexId(resolveAccountAuthNamespace())
      }
    : undefined;
  const multiRegion = {
    regions,
    defaultRegionId: defaultRegion.regionId,
    lookupStore: input.regionLookupStore,
    credentialPlacement,
    observability: input.observability
  };
  const server = accountAuthfn(regions).createServer({
    database: withSignupMarks(input.database, input),
    stores: input.stores,
    rateLimit:
      input.rateLimit ??
      {
        enabled: true,
        mode: input.stores.atomicKv ? "strict" : "best-effort"
      },
    environment: authFnMultiRegionEnvironment(multiRegion),
    observability: input.observability,
    hooks: input.hooks,
    pluginRuntime: {
      password: {
        otp: {
          delivery: input.delivery,
          message: input.deliveryMessage
        }
      },
      emailOtp: {
        delivery: input.delivery,
        message: input.deliveryMessage
      },
      socialOAuth: {
        ...input.oauthPlugin,
        diagnostics:
          input.oauthPlugin?.diagnostics ?? createAccountOAuthDiagnostics(),
        providers: oauthProviders
      },
      oauthProvider: input.oauthProvider ?? accountOAuthProviderRuntime(),
      twoFactor: {
        issuer: process.env.AUTHFN_2FA_ISSUER ?? "Nucleus",
        encryptionKeyRef: ACCOUNT_TOTP_KEY_REF,
        encryptionKeyResolver: input.twoFactorKeyResolver,
        authorizeEnrollment: mayEnrollAuthenticator
      },
      nucleusLifecycle: { grantSignupBenefits: input.grantSignupBenefits },
      ...(placementDirectory
        ? { nucleusPlacements: { directory: placementDirectory, regionId: input.regionId } }
        : {})
    }
  });
  trackSignupRequests(server.router);
  return server;
}

function resolveCookieSecure(authority: string): boolean {
  const explicit = readBoolean(process.env.AUTHFN_COOKIE_SECURE);
  if (explicit !== undefined) {
    return explicit;
  }

  try {
    return new URL(authority).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

function readBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return undefined;
}

function resolveRegions(): AuthFnMultiRegionRegionConfig[] {
  const raw = process.env.ACCOUNT_REGIONS_JSON;
  if (raw) {
    return JSON.parse(raw) as AuthFnMultiRegionRegionConfig[];
  }

  const authority = process.env.ACCOUNT_AUTHORITY ?? "http://127.0.0.1:8787";
  const domain = process.env.ACCOUNT_COOKIE_DOMAIN;
  return [
    {
      regionId: process.env.ACCOUNT_REGION_ID ?? "local",
      authority,
      hosts: [new URL(authority).hostname],
      domain,
      cookie: domain ? { domain } : undefined,
      oauth: {
        google: optionalOAuthProvider("GOOGLE"),
        apple: optionalOAuthProvider("APPLE")
      }
    }
  ];
}

function resolveOAuthProviders() {
  return {
    google: optionalOAuthProvider("GOOGLE"),
    apple: optionalOAuthProvider("APPLE")
  };
}

function optionalOAuthProvider(prefix: "GOOGLE" | "APPLE") {
  const clientId = process.env[`${prefix}_OAUTH_CLIENT_ID`];
  if (!clientId) {
    return undefined;
  }

  const configuredReturnTo = readCsv(process.env[`${prefix}_OAUTH_RETURN_TO`]);
  const providerReturnTo = withNativeOAuthReturnTargets(configuredReturnTo);
  const fallbackReturnTo = withNativeOAuthReturnTargets(
    readCsv(process.env.ACCOUNT_CORS_ORIGINS)
  );
  const appleClientSecretResolver =
    prefix === "APPLE" ? resolveAppleClientSecretResolver(clientId) : undefined;

  return {
    clientId,
    ...(appleClientSecretResolver
      ? { clientSecretResolver: appleClientSecretResolver }
      : { clientSecret: process.env[`${prefix}_OAUTH_CLIENT_SECRET`] }),
    allowlistedRedirectUris: readCsv(
      process.env[`${prefix}_OAUTH_REDIRECT_URIS`]
    ),
    allowlistedReturnTo:
      configuredReturnTo.length > 0 ? providerReturnTo : fallbackReturnTo,
    ...(prefix === "APPLE"
      ? { nativeClientIds: resolveAppleNativeClientIds() }
      : {}),
    scopes:
      prefix === "GOOGLE" ? ["openid", "email", "profile"] : ["name", "email"]
  };
}

function resolveAppleNativeClientIds(): string[] {
  const configured = readCsv(process.env.APPLE_OAUTH_NATIVE_CLIENT_IDS);
  if (configured.length > 0) {
    return configured;
  }
  return ["io.nucleum", "io.memotron", "io.pointron"];
}

function withNativeOAuthReturnTargets(values: string[]): string[] {
  return Array.from(new Set([...values, ...nativeOAuthReturnTargets()]));
}

function nativeOAuthReturnTargets(): string[] {
  return ["nucleum", "memotron", "pointron"].map(
    (scheme) => `${scheme}://oauthsignin`
  );
}

function createAccountOAuthDiagnostics(): NonNullable<
  SocialOAuthPluginRuntimeConfig["diagnostics"]
> {
  return {
    tokenExchange: {
      includeSuccessful: process.env.AUTHFN_OAUTH_DEBUG === "true",
      sink: (diagnostic: OAuthTokenExchangeDiagnostic) => {
        sendAccountDebugLog({
          level: diagnostic.ok ? "info" : "warn",
          message: `${diagnostic.provider} oauth token exchange`,
          payload: diagnostic,
          tags: ["authfn", "oauth", diagnostic.provider, "token-exchange"]
        });
      }
    }
  };
}

function resolveAppleClientSecretResolver(
  clientId: string
): AuthFnSocialProviderConfig["clientSecretResolver"] | undefined {
  const staticJwt =
    readOptionalEnv("APPLE_OAUTH_CLIENT_SECRET_JWT") ??
    readOptionalEnv("APPLE_JWT") ??
    readJwtEnv("APPLE_OAUTH_CLIENT_SECRET");
  const privateKey =
    readOptionalEnv("APPLE_OAUTH_PRIVATE_KEY") ??
    readOptionalEnv("APPLE_PRIVATE_KEY") ??
    readPemEnv("APPLE_OAUTH_CLIENT_SECRET");
  const teamId =
    readOptionalEnv("APPLE_TEAM_ID") ?? readOptionalEnv("APPLE_OAUTH_TEAM_ID");
  const keyId =
    readOptionalEnv("APPLE_KEY_ID") ?? readOptionalEnv("APPLE_OAUTH_KEY_ID");

  return createAppleClientSecretResolver({
    clientId,
    staticJwt,
    privateKey,
    teamId,
    keyId,
    ttlSeconds: resolveAppleClientSecretTtlSeconds()
  });
}

function resolveAppleClientSecretTtlSeconds() {
  const parsed = Number(process.env.APPLE_CLIENT_SECRET_TTL_SECONDS);
  const maxAppleTtlSeconds = 180 * 24 * 60 * 60;
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(Math.floor(parsed), maxAppleTtlSeconds);
  }
  return 30 * 24 * 60 * 60;
}

function readOptionalEnv(key: string) {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
}

function readJwtEnv(key: string) {
  const value = readOptionalEnv(key);
  return value && value.split(".").length === 3 ? value : undefined;
}

function readPemEnv(key: string) {
  const value = readOptionalEnv(key);
  return value?.includes("BEGIN PRIVATE KEY") ? value : undefined;
}
