/** Saves pending edits for a resource and reports whether edit mode may close. */
export type EditModeFinisher = () => Promise<boolean>;

const finishers = new Map<string, Set<EditModeFinisher>>();

/**
 * Registers how a resource's open editor finishes, for example by saving a
 * title draft, so a Done control closes edit mode only after the save. A
 * resource can have several editors open at once, such as a collection's
 * top bar title and its body title; each registers its own finisher.
 * `isFirst` runs it before the finishers already registered, for an editor
 * that must save before another one closes edit mode itself. Returns the
 * release function.
 */
export function registerEditModeFinisher(
  resourceId: string,
  finish: EditModeFinisher,
  options: { isFirst?: boolean } = {}
) {
  const current = finishers.get(resourceId) ?? new Set();
  const registered = options.isFirst
    ? new Set([finish, ...current])
    : current.add(finish);
  finishers.set(resourceId, registered);
  return () => {
    const current = finishers.get(resourceId);
    if (!current?.delete(finish)) return;
    if (current.size === 0) finishers.delete(resourceId);
  };
}

/**
 * Finishes each of a resource's registered editors in the order they
 * registered, then closes edit mode only when all of them succeeded; the
 * first that fails stops the rest. Without a registered editor it closes
 * right away.
 */
export async function finishEditMode(resourceId: string, close: () => void) {
  for (const finish of [...(finishers.get(resourceId) ?? [])]) {
    if (!(await finish())) return;
  }
  close();
}
