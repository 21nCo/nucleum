import { bigint, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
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

/**
 * The generated link table plus a GIN index on `tags`, which the DataFn
 * generator cannot declare. App-scope checks look links up by the tags they
 * name, and only a GIN index with the default operator class serves that filter.
 */
export const record_links = pgTable("record_links", {
  __ns: text("__ns").notNull(),
  createdAt: bigint("created_at", { mode: "number" }),
  createdBy: text("created_by"),
  fromResource: text("from_resource").notNull(),
  id: text("id").notNull(),
  in: text("in").notNull(),
  linkType: text("link_type"),
  location: text("location"),
  out: text("out").notNull(),
  tags: jsonb("tags"),
  toResource: text("to_resource").notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }),
  updatedBy: text("updated_by")
}, (table) => [
  primaryKey({ columns: [table.__ns, table.id] }),
  index("idx_record_links___ns").on(table.__ns),
  uniqueIndex("record_links_in_out_idx").on(table.__ns, table.fromResource, table.in, table.toResource, table.out, table.linkType),
  index("record_links_in_idx").on(table.__ns, table.fromResource, table.in),
  index("record_links_out_idx").on(table.__ns, table.toResource, table.out),
  index("record_links_tags_idx").using("gin", table.tags)
]);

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
  diagnosticReports,
  record_links
};
