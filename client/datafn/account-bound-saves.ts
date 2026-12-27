/** Saves under way that only the account they were made in may take. */
const boundSaves = new Set<{ account: string; ids: string[] }>();

/** The account a request has to name because it carries a bound save, if any. */
export function resolveBoundAccount(body: unknown) {
  if (boundSaves.size === 0 || typeof body !== "string") return undefined;
  const sent: { id?: string }[] = [JSON.parse(body)].flat();
  return [...boundSaves].find(({ ids }) =>
    sent.some(({ id }) => id !== undefined && ids.includes(id))
  )?.account;
}

/** Binds requests to their account even if the active credential changes. */
export async function sendForAccount<T>(
  account: string,
  ids: string[],
  send: () => Promise<T>
): Promise<T> {
  const save = { account, ids };
  boundSaves.add(save);
  try {
    return await send();
  } finally {
    boundSaves.delete(save);
  }
}
