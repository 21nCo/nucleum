/** Cloudflare bindings and environment values available to the account Worker. */
export interface AccountWorkerEnv {
  ACCOUNT_DB?: {
    connectionString: string;
  };
  SYNC_DB?: {
    connectionString: string;
  };
  ACCOUNT_CACHE?: KVNamespace;
  AUTHFN_REGION_LOOKUP?: DurableObjectNamespace;
  ACCOUNT_RUNTIME_STORES?: DurableObjectNamespace;
  AUTHFN_TOTP_ENCRYPTION_KEY?: CloudflareSecretsStoreBinding | string;
  /** Exactly `true` lets every signed-in user enroll an authenticator; see `mayEnrollAuthenticator`. */
  AUTHFN_TOTP_ENROLLMENT_OPEN?: string;
  /** Comma-separated account IDs that may enroll while enrollment is restricted. */
  AUTHFN_TOTP_ENROLLMENT_TEST_ACCOUNT_IDS?: string;
  /** `gateway` when `/mcp` and `/v1` serve only requests the interfaces edge routed here. */
  ACCOUNT_INTERFACES_ROUTING?: string;
  /** JSON keyring that verifies the interfaces edge's routing assertions. */
  INTERFACES_ROUTING_KEYRING?: CloudflareSecretsStoreBinding | string;
  DATABASE_URL?: string;
  DATAFN_DATABASE_URL?: string;
  BILLFN_ENABLED?: string;
  BILLFN_REGION?: string;
  BILLFN_DODO_ENVIRONMENT?: string;
  BILLFN_DODO_API_KEY?: CloudflareSecretsStoreBinding | string;
  BILLFN_DODO_WEBHOOK_SECRET?: CloudflareSecretsStoreBinding | string;
  BILLFN_INTERNAL_TOKEN?: CloudflareSecretsStoreBinding | string;
  BILLFN_OPS_TOKEN?: CloudflareSecretsStoreBinding | string;
  /** `request` (default) or `commit`; see `readCommitDeletionSecrets`. */
  FILEFN_DELETION_MODE?: string;
  /** Comma-separated secrets sealing DataFn commit events; the first seals new ones. */
  DATAFN_COMMIT_EVENT_SECRET?: CloudflareSecretsStoreBinding | string;
  /** `local` (default), `remote` or `both`; see `services/account/config/environments.json`. */
  FILEFN_PROCESSING_MODE?: string;
  /** The region's `filefn.processing` queue producer (`remote` and `both` modes). */
  FILEFN_PROCESSING_QUEUE?: Queue;
  /** The region's processing container Durable Object (`remote` and `both` modes). */
  FILEFN_PROCESSING_CONTAINER?: DurableObjectNamespace;
  [key: string]: unknown;
}

/** Cloudflare Secrets Store binding exposed to the Worker runtime. */
export interface CloudflareSecretsStoreBinding {
  get(): Promise<string>;
  [key: string]: unknown;
}
