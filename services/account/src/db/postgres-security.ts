import {
  isVerifiedPostgresTarget,
  postgresUrlTarget,
  type PostgresUrlTarget
} from "@21n/file-processing/postgres-url";

/**
 * Requires remote Postgres connections to verify the database server
 * certificate. The hosts and TLS mode are the ones postgres.js derives from
 * the URL (`postgresUrlTarget`), so every host it would connect to must be
 * loopback unless its TLS mode is `verify-full`.
 */
export function requireSecureRemotePostgresUrl(value: string): void {
  let target: PostgresUrlTarget;
  try {
    target = postgresUrlTarget(value);
  } catch {
    throw new Error("Postgres connection string must be a valid URL");
  }

  if (!["postgres:", "postgresql:"].includes(target.protocol)) {
    throw new Error(
      "Postgres connection string must use the postgres protocol"
    );
  }
  if (
    ["sslmode", "sslrootcert"].some(
      (name) => target.searchParams.getAll(name).length > 1
    )
  ) {
    throw new Error(
      "Postgres connection string must not repeat TLS parameters"
    );
  }

  const hosts = target.hosts.map((host) => host.toLowerCase());
  const ssl = target.ssl && target.ssl.toLowerCase();
  if (!isVerifiedPostgresTarget({ hosts, ssl })) {
    throw new Error(
      "Remote Postgres connection string must use sslmode=verify-full"
    );
  }
}

/**
 * Returns the pinned root CA for dev DataFn migrations, or undefined when the
 * strict check must apply. The dev Railway databases present a certificate for
 * `localhost` signed by a per-instance `root-ca`, so they can never pass
 * `verify-full`; dev migrations instead verify the chain against that pinned
 * CA and skip only the hostname check. Every other environment stays strict.
 */
export function devMigrationRootCa(
  env: Record<string, string | undefined>
): string | undefined {
  if (env.DATAFN_DEPLOY_ENVIRONMENT !== "dev") {
    return undefined;
  }
  const rootCa = env.DATAFN_DEV_ROOT_CA_PEM?.trim();
  return rootCa ? rootCa : undefined;
}
