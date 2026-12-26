import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, type PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import { accountFileDeletions } from "../datafn/file-deletions.schema.js";
import { accountPurges } from "../datafn/account-purges.schema.js";
import { diagnosticReports } from "../support/diagnostic-reports.schema.js";
import { schema as generatedSchema } from "./generated/datafn/datafn-schema.drizzle.js";

export * from "./generated/datafn/datafn-schema.drizzle.js";
export { accountFileDeletions, accountPurges, diagnosticReports };

/**
 * DataFn uses revision storage that the 0.1.6 generator omits.
 * Remove these definitions once the DataFn CLI generates this table and both
 * nullable revision columns on the change log.
 */
export const __datafn_revisions = pgTable("__datafn_revisions", {
  id: text("id").primaryKey(),
  namespace: text("namespace"),
  resource: text("resource"),
  record_id: text("record_id"),
  rev: integer("rev"),
  deleted: integer("deleted"),
  updated_at: text("updated_at")
});

/** The deployed change log includes nullable revision fields for older writers. */
export const __datafn_changes = pgTable("__datafn_changes", {
  id: text("id").primaryKey(),
  namespace: text("namespace"),
  server_seq: integer("server_seq"),
  resource: text("resource"),
  record_id: text("record_id"),
  op: text("op"),
  record: text("record"),
  created_at: text("created_at"),
  rev: integer("rev"),
  rev_certified: integer("rev_certified")
}, (table) => [
  index("__datafn_changes_namespace_server_seq_idx").on(table.namespace, table.server_seq)
]);

/** Where Drizzle keeps the function that lists a table's keys and indexes. */
const extraConfig = Symbol.for("drizzle:ExtraConfigBuilder");
type LinkTable = typeof generatedSchema.record_links;
type ExtraConfig = (columns: LinkTable) => PgTableExtraConfigValue[];

/**
 * Adds two indexes to the generated link table that the DataFn generator cannot
 * declare. App-scope checks look links up by the tags they name. The GIN index
 * with the default operator class serves tags stored as JSON arrays. The
 * partial index finds tags stored as JSON text; its bounds are those of
 * `readTextTagLinks` in `datafn/app-scopes.ts`, and it is normally empty.
 */
function indexLinkTags(table: LinkTable & { [extraConfig]?: ExtraConfig }): void {
  const generatedConfig = table[extraConfig];
  if (!generatedConfig) throw new Error("The generated link table declares no keys or indexes");
  table[extraConfig] = (columns) => [
    ...generatedConfig(columns),
    index("record_links_tags_idx").using("gin", columns.tags),
    index("record_links_text_tags_idx").on(columns.__ns)
      .where(sql`${columns.tags} >= '""'::jsonb AND ${columns.tags} < '["\\\\"]'::jsonb`)
  ];
}
indexLinkTags(generatedSchema.record_links);

/** DataFn 0.9 includes this table in namespace erasure even without event capture. */
export const __datafn_commit_events = pgTable("__datafn_commit_events", {
  id: text("id").primaryKey(),
  namespace: text("namespace"),
  namespace_key: text("namespace_key"),
  type: text("type"),
  resource: text("resource"),
  record_id: text("record_id"),
  payload: text("payload"),
  event_seal: text("event_seal"),
  state: text("state"),
  decision: text("decision"),
  decision_seal: text("decision_seal"),
  generation: integer("generation"),
  fence_token: text("fence_token"),
  attempts: integer("attempts"),
  next_attempt_at: text("next_attempt_at"),
  last_error: text("last_error"),
  created_at: text("created_at"),
  updated_at: text("updated_at")
});

/** The regional sync mapping, with the same table instances Drizzle Kit reads from the named exports. */
export const schema = {
  ...generatedSchema,
  __datafn_changes,
  __datafn_commit_events,
  __datafn_revisions,
  accountFileDeletions,
  accountPurges,
  diagnosticReports
};
