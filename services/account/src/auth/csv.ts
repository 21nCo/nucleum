/** Reads a comma-separated setting; blank entries are dropped and an unset value gives an empty list. */
export function readCsv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
