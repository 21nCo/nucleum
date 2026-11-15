/**
 * Pure mapping from raw Memotron DynamoDB items (as cached by the read-only
 * `memotron` CLI) to a DataFn import payload that Settings → Data → Restore
 * accepts. No I/O here, so it can be unit tested with synthetic records.
 *
 * Steps: clean raw items (DynamoDB keys, JSON-string fields, "$NONE"
 * placeholders) → legacy local backup format → the app's own legacy converter
 * and id normalizer → schema type checks (numeric strings such as `density`
 * become numbers) → drop rows that point at records missing from the export.
 */
import { validateFieldValue } from "@datafn/core";
import { nucleumDatafnSchema } from "@nucleum/schema/datafn";
import { Product } from "@nucleum/schema/product.type";
import {
  convertLegacyLocalDataBackupToDatafnImport,
  normalizeLegacyDatafnImportIds
} from "@nucleum/persistence/legacy-backup/datafn-import";
import {
  isImportableLegacyStore,
  resolveLegacyStoreResource
} from "@nucleum/persistence/legacy-backup/record-conversion";
import type {
  LegacyDatafnImportPayload,
  LegacyLocalDataBackup
} from "@nucleum/persistence/legacy-backup/types";

/** Raw partitions keyed by Memotron resource name (node, file, link, ...). */
export type MemotronPartitions = Record<string, unknown[]>;

/** Counts only; never record contents. */
export type MemotronImportSummary = {
  source: Record<string, number>;
  resources: Record<string, number>;
  joins: Record<string, number>;
  skipped: Record<string, number>;
  fieldDrops: Record<string, number>;
  coercions: Record<string, number>;
};

export type MemotronImportResult = {
  payload: LegacyDatafnImportPayload;
  summary: MemotronImportSummary;
};

const NONE_MARKER = "$NONE";

/** DynamoDB key and partition bookkeeping that is not part of the record. */
const DYNAMO_KEY_FIELDS = new Set([
  "PK",
  "SK",
  "GSI1PK",
  "GSI1SK",
  "GSI2PK",
  "GSI2SK",
  "userId",
  "spaceId",
  "surrealMigrationDate",
  "modifiedAtUnix"
]);

/** Fields Memotron stored as JSON strings in some records. */
const JSON_STRING_FIELDS = new Set([
  "body",
  "metadata",
  "config",
  "trashInformation",
  "avatar",
  "coverLayout",
  "properties",
  "views",
  "collections",
  "children",
  "mdParent",
  "tags",
  "processing",
  "data",
  "tabs"
]);

/** Reference fields where Python's stringified `None` means "absent". */
const REFERENCE_FIELDS = new Set([
  "createdBy",
  "modifiedBy",
  "creationContext",
  "parent",
  "file",
  "in",
  "out",
  "typeToExtend"
]);

const CAPABILITY_FIELDS: Record<string, { type: string; nullable: boolean }> = {
  createdAt: { type: "date", nullable: true },
  updatedAt: { type: "date", nullable: true },
  createdBy: { type: "string", nullable: true },
  updatedBy: { type: "string", nullable: true },
  trashedAt: { type: "date", nullable: true },
  trashedBy: { type: "string", nullable: true },
  isArchived: { type: "boolean", nullable: false },
  visibility: { type: "string", nullable: true }
};

type FieldDef = {
  name: string;
  type: string;
  required?: boolean;
  nullable?: boolean;
};
type ResourceDef = { name: string; idPrefix?: string; fields: FieldDef[] };
type RelationDef = {
  from: string | string[];
  to: string | string[];
  type: string;
  relation?: string;
  fkField?: string;
  metadata?: Array<{ name: string; type: string }>;
};

const schemaResources = new Map<string, ResourceDef>(
  (nucleumDatafnSchema.resources as unknown as ResourceDef[]).map(
    (resource) => [resource.name, resource]
  )
);
const schemaRelations = (nucleumDatafnSchema.relations ??
  []) as unknown as RelationDef[];

function increment(counter: Record<string, number>, key: string, by = 1) {
  counter[key] = (counter[key] ?? 0) + by;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeJsonString(value: string) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null ? parsed : value;
  } catch {
    return value;
  }
}

/** Removes "$NONE" placeholders anywhere inside a value. */
function stripNone(value: unknown): unknown {
  if (value === NONE_MARKER) return undefined;
  if (Array.isArray(value)) {
    return value.map(stripNone).filter((item) => item !== undefined);
  }
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const cleaned = stripNone(item);
      if (cleaned !== undefined) result[key] = cleaned;
    }
    return result;
  }
  return value;
}

/**
 * Cleans one raw DynamoDB item: drops key fields, decodes JSON-string fields,
 * removes "$NONE"/null placeholders and stringified `None` references.
 */
export function cleanMemotronItem(
  item: unknown
): Record<string, unknown> | undefined {
  if (!isPlainObject(item)) return undefined;
  const result: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(item)) {
    if (DYNAMO_KEY_FIELDS.has(key)) continue;
    if (raw === null || raw === undefined || raw === NONE_MARKER) continue;
    if (REFERENCE_FIELDS.has(key) && (raw === "None" || raw === "")) continue;
    const decoded =
      typeof raw === "string" && JSON_STRING_FIELDS.has(key)
        ? decodeJsonString(raw)
        : raw;
    const cleaned = stripNone(decoded);
    if (cleaned === undefined) continue;
    result[key] = cleaned;
  }
  const id = typeof item.id === "string" ? item.id : item.SK;
  if (typeof id === "string" && id && result.id === undefined) result.id = id;
  return typeof result.id === "string" && result.id ? result : undefined;
}

/** Wraps cleaned partitions in the app's legacy local backup format. */
export function toLegacyBackup(
  partitions: MemotronPartitions,
  summary: MemotronImportSummary,
  exportedAt = new Date().toISOString()
): LegacyLocalDataBackup {
  const stores: LegacyLocalDataBackup["databases"][number]["stores"] = [];
  for (const [storeName, items] of Object.entries(partitions)) {
    if (!Array.isArray(items)) continue;
    increment(summary.source, storeName, items.length);
    if (!isImportableLegacyStore(storeName)) {
      increment(
        summary.skipped,
        `${storeName}: no matching DataFn resource`,
        items.length
      );
      continue;
    }
    const records: Array<{ key: unknown; value: unknown }> = [];
    for (const item of items) {
      const cleaned = cleanMemotronItem(item);
      if (!cleaned) {
        increment(summary.skipped, `${storeName}: record has no id`);
        continue;
      }
      records.push({ key: cleaned.id, value: cleaned });
    }
    stores.push({
      name: storeName,
      keyPath: "id",
      autoIncrement: false,
      indexes: [],
      records
    });
  }
  return {
    schema: "nucleum-legacy-local-data-backup",
    version: 1,
    exportedAt,
    product: Product.MEMOTRON,
    databases: [
      {
        name: "memotron-dynamodb",
        version: 1,
        provider: "indexeddb",
        stores
      }
    ]
  };
}

/** Coerces a value toward a DataFn field type; returns undefined to drop it. */
function coerceField(
  type: string,
  nullable: boolean,
  value: unknown,
  counterKey: string,
  summary: MemotronImportSummary
): unknown {
  if (value === undefined) return undefined;
  if (type === "number" && typeof value === "string" && value.trim()) {
    const number = Number(value);
    if (Number.isFinite(number)) {
      increment(summary.coercions, `${counterKey}: string → number`);
      return number;
    }
  }
  if (type === "boolean" && (value === "true" || value === "false")) {
    increment(summary.coercions, `${counterKey}: string → boolean`);
    return value === "true";
  }
  if (type === "date" && typeof value === "string" && value.trim()) {
    const time = Date.parse(value);
    if (
      Number.isFinite(time) &&
      !validateFieldValue(type, value, nullable).ok
    ) {
      increment(summary.coercions, `${counterKey}: date string → ISO`);
      return new Date(time).toISOString();
    }
  }
  if (validateFieldValue(type, value, nullable).ok) return value;
  increment(summary.fieldDrops, `${counterKey}: not a valid ${type}`);
  return undefined;
}

function typeResourceRecord(
  resource: ResourceDef,
  record: Record<string, unknown>,
  summary: MemotronImportSummary
): Record<string, unknown> | undefined {
  const fields = new Map(resource.fields.map((field) => [field.name, field]));
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "id") {
      result.id = value;
      continue;
    }
    const field = fields.get(key);
    const capability = CAPABILITY_FIELDS[key];
    const type = field?.type ?? capability?.type;
    if (!type) {
      increment(summary.fieldDrops, `${resource.name}.${key}: not in schema`);
      continue;
    }
    const nullable = field?.nullable ?? capability?.nullable ?? false;
    const typed = coerceField(
      type,
      nullable,
      value,
      `${resource.name}.${key}`,
      summary
    );
    if (typed !== undefined) result[key] = typed;
  }
  if (typeof result.id !== "string" || !result.id) {
    increment(summary.skipped, `${resource.name}: missing id`);
    return undefined;
  }
  if (resource.idPrefix && !result.id.startsWith(`${resource.idPrefix}:`)) {
    increment(summary.skipped, `${resource.name}: id has the wrong prefix`);
    return undefined;
  }
  for (const field of resource.fields) {
    if (field.required && field.name !== "id" && result[field.name] == null) {
      increment(
        summary.skipped,
        `${resource.name}: required field ${field.name} missing or invalid`
      );
      return undefined;
    }
  }
  return result;
}

function endpointNames(value: string | string[]) {
  return Array.isArray(value) ? value : [value];
}

function joinMetadataTypes() {
  const result = new Map<string, Map<string, string>>();
  for (const relation of schemaRelations) {
    if (relation.type !== "many-many") continue;
    for (const from of endpointNames(relation.from)) {
      for (const to of endpointNames(relation.to)) {
        const types = new Map<string, string>([
          ["createdAt", "date"],
          ["updatedAt", "date"],
          ["createdBy", "string"],
          ["updatedBy", "string"]
        ]);
        for (const meta of relation.metadata ?? []) {
          types.set(meta.name, meta.type);
        }
        result.set(`join_${from}_${relation.relation}_${to}`, types);
      }
    }
  }
  return result;
}

/**
 * Applies schema types to every row, then removes join rows and foreign keys
 * that point at records missing from the payload (e.g. views and properties,
 * which the memotron cache does not hold).
 */
export function finalizePayload(
  payload: LegacyDatafnImportPayload,
  summary: MemotronImportSummary
): LegacyDatafnImportPayload {
  const resources: LegacyDatafnImportPayload["resources"] = {};
  const knownIds = new Set<string>();
  for (const [name, records] of Object.entries(payload.resources)) {
    const resource = schemaResources.get(name);
    if (!resource) {
      increment(
        summary.skipped,
        `${name}: resource not in schema`,
        records.length
      );
      continue;
    }
    const typed = records
      .map((record) => typeResourceRecord(resource, record, summary))
      .filter((record): record is Record<string, unknown> => Boolean(record));
    if (typed.length) resources[name] = typed;
    typed.forEach((record) => knownIds.add(record.id as string));
  }

  for (const relation of schemaRelations) {
    if (relation.type === "many-many" || !relation.fkField) continue;
    for (const from of endpointNames(relation.from)) {
      for (const record of resources[from] ?? []) {
        const target = record[relation.fkField];
        if (typeof target === "string" && !knownIds.has(target)) {
          delete record[relation.fkField];
          increment(
            summary.fieldDrops,
            `${from}.${relation.fkField}: points at a record not in the export`
          );
        }
      }
    }
  }

  const metadataTypes = joinMetadataTypes();
  const joins: Record<string, Array<Record<string, unknown>>> = {};
  for (const [storeName, rows] of Object.entries(payload.joins ?? {})) {
    const types = metadataTypes.get(storeName);
    if (!types) {
      increment(
        summary.skipped,
        `${storeName}: relation not in schema`,
        rows.length
      );
      continue;
    }
    const kept: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      const from = row.from;
      const to = row.to;
      if (typeof from !== "string" || typeof to !== "string") {
        increment(summary.skipped, `${storeName}: missing endpoint`);
        continue;
      }
      if (!knownIds.has(from) || !knownIds.has(to)) {
        const missing = !knownIds.has(to) ? to : from;
        const missingResource = missing.split(":")[0];
        increment(
          summary.skipped,
          `${storeName}: ${missingResource} record not in the export`
        );
        continue;
      }
      const result: Record<string, unknown> = { from, to };
      for (const [key, value] of Object.entries(row)) {
        if (key === "from" || key === "to") continue;
        if (key === "fromResource" || key === "toResource") {
          result[key] = value;
          continue;
        }
        const type = types.get(key);
        if (!type) {
          increment(summary.fieldDrops, `${storeName}.${key}: not in schema`);
          continue;
        }
        const typed = coerceField(
          type,
          true,
          value,
          `${storeName}.${key}`,
          summary
        );
        if (typed !== undefined) result[key] = typed;
      }
      kept.push(result);
    }
    if (kept.length) joins[storeName] = kept;
  }

  for (const [name, records] of Object.entries(resources)) {
    summary.resources[name] = records.length;
  }
  for (const [name, rows] of Object.entries(joins)) {
    summary.joins[name] = rows.length;
  }
  return { ...payload, resources, joins, kv: payload.kv ?? {} };
}

/** Full pipeline: raw Memotron partitions → importable DataFn payload. */
export function buildMemotronImport(
  partitions: MemotronPartitions
): MemotronImportResult {
  const summary: MemotronImportSummary = {
    source: {},
    resources: {},
    joins: {},
    skipped: {},
    fieldDrops: {},
    coercions: {}
  };
  const backup = toLegacyBackup(partitions, summary);
  for (const store of backup.databases[0].stores) {
    if (store.name === "link" || store.name === "nodelinks") continue;
    if (!resolveLegacyStoreResource(store.name)) continue;
    const ids = new Set(store.records.map((record) => record.key));
    const duplicates = store.records.length - ids.size;
    if (duplicates > 0) {
      increment(
        summary.skipped,
        `${store.name}: duplicate id merged`,
        duplicates
      );
    }
  }
  const converted = convertLegacyLocalDataBackupToDatafnImport(backup);
  const normalized = normalizeLegacyDatafnImportIds(converted);
  const payload = finalizePayload(normalized, summary);

  const convertedResourceCount = Object.values(converted.resources).reduce(
    (total, records) => total + records.length,
    0
  );
  const sourceResourceCount = backup.databases[0].stores
    .filter(
      (store) =>
        store.name !== "link" &&
        store.name !== "nodelinks" &&
        resolveLegacyStoreResource(store.name)
    )
    .reduce(
      (total, store) => total + new Set(store.records.map((r) => r.key)).size,
      0
    );
  const dropped = sourceResourceCount - convertedResourceCount;
  if (dropped > 0) {
    increment(
      summary.skipped,
      "converter: record rejected by legacy converter",
      dropped
    );
  }
  const linkStore = backup.databases[0].stores.find(
    (store) => store.name === "link"
  );
  if (linkStore) {
    const linkRows = linkStore.records.filter((record) => {
      const value = record.value as Record<string, unknown>;
      return typeof value.in !== "string" || typeof value.out !== "string";
    }).length;
    if (linkRows > 0) {
      increment(summary.skipped, "link: missing in/out endpoint", linkRows);
    }
  }
  return { payload, summary };
}
