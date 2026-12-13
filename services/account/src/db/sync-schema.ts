import { integer, pgTable, text } from "drizzle-orm/pg-core";

/**
 * Drizzle schema of the regional sync database: the generated DataFn mapping
 * and the tables maintained beside it. Migrations are generated from it.
 */
export * from "./generated/datafn/datafn-schema.drizzle.js";
export * from "../datafn/file-deletions.schema.js";

/** DataFn's runtime revision table, omitted by the pinned DataFn schema generator. */
export const __datafn_revisions = pgTable("__datafn_revisions", {
  id: text("id").primaryKey(),
  namespace: text("namespace"),
  resource: text("resource"),
  record_id: text("record_id"),
  rev: integer("rev"),
  deleted: integer("deleted"),
  updated_at: text("updated_at"),
});
