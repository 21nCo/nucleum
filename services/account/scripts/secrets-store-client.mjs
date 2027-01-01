/** Lists Secrets Store metadata, optionally following every page. */
export async function listSecrets(accountId, storeId, token, { allPages = false, redactErrors = false } = {}) {
  const pathname = `/secrets_store/stores/${storeId}/secrets`;
  const secrets = [];
  let page = 1;
  let totalPages;
  do {
    const { result, result_info } = await cloudflare(
      accountId, allPages ? `${pathname}?page=${page}` : pathname, token,
      { redirect: allPages ? 'error' : undefined, redactErrors }
    );
    secrets.push(...(Array.isArray(result) ? result : result?.secrets ?? []));
    totalPages = allPages ? result_info?.total_pages ?? 1 : 1;
    page++;
  } while (page <= totalPages);
  return secrets;
}

/** Creates new secrets in the selected store. */
export async function createSecrets(accountId, storeId, token, secrets, { redirect, redactErrors = false } = {}) {
  const { result } = await cloudflare(accountId, `/secrets_store/stores/${storeId}/secrets`, token, {
    method: 'POST',
    body: secrets,
    redirect,
    redactErrors
  });
  return Array.isArray(result) ? result : result?.secrets ?? secrets.map((secret) => ({ name: secret.name }));
}

/** Replaces one secret by ID for the existing sync command. */
export async function updateSecret(accountId, storeId, secretId, token, secret) {
  const { result } = await cloudflare(accountId, `/secrets_store/stores/${storeId}/secrets/${secretId}`, token, {
    method: 'PUT',
    body: secret
  });
  return result;
}

async function cloudflare(accountId, pathname, token, options = {}) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}${pathname}`, {
    method: options.method ?? 'GET',
    redirect: options.redirect,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const payload = await response.json().catch((error) => {
    if (!options.redactErrors) throw error;
    return null;
  });
  if (options.redactErrors && (!response.ok || !payload?.success)) {
    const codes = Array.isArray(payload?.errors) ? payload.errors.map((error) => error?.code).filter(Number.isInteger) : [];
    throw new Error(`Cloudflare API failed (HTTP ${response.status}, codes: ${JSON.stringify(codes)})`);
  }
  if (!payload.success) {
    throw new Error(`Cloudflare API failed: ${JSON.stringify(payload.errors)}`);
  }
  return payload;
}
