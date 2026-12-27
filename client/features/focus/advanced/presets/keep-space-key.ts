/** Keeps Space for the focused button; the global focus shortcut would cancel its click. */
export function keepSpaceKey(event: KeyboardEvent) {
  if (event.key !== " ") return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  event.stopPropagation();
}
