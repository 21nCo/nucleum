export const ACCOUNT_AUTH_NAMESPACE = 'nucleus_account';

/** AuthFn namespace of the account service's users, sessions and credentials. */
export function resolveAccountAuthNamespace(): string {
  return process.env.AUTHFN_NAMESPACE ?? ACCOUNT_AUTH_NAMESPACE;
}
