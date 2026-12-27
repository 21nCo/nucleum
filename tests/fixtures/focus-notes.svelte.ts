/** Creates notes with the same reactive state as SessionNotes. */
export function createReactiveNotes<T extends object>(value: T): T {
  const notes = $state(value);
  return notes;
}
