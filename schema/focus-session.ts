/** Parses the timestamp encodings stored in Focus snapshots. */
export function resolveSessionDate(value: unknown): Date | undefined {
  const direct = parseDateValue(value);
  if (direct) return direct;
  if (!value || typeof value !== "object") return;
  if ("getTime" in value && typeof value.getTime === "function") {
    const timestamp = value.getTime();
    if (Number.isFinite(timestamp)) return new Date(timestamp);
  }
  const record = value as Record<string, unknown>;
  for (const key of ["value", "date", "iso", "datetime", "$date", "epochMs", "ms"]) {
    const nested = parseDateValue(record[key]);
    if (nested) return nested;
  }
  if (typeof record.toString !== "function") return;
  try {
    return parseDateValue(String(value));
  } catch {
    return;
  }
}

function parseDateValue(value: unknown): Date | undefined {
  if (!(value instanceof Date) && typeof value !== "string" && typeof value !== "number") return;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}
