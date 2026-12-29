import { bigint, index, pgTable, text } from "drizzle-orm/pg-core";

/**
 * Diagnostic reports people send from the app, in the regional sync database.
 * `report` and `note` are free text that may hold personal data, so they must
 * never be logged. `account_id` is the signed-in account, or null for a report
 * sent without a session. The indexes serve removing old rows by `received_at`
 * and removing an account's rows.
 */
export const diagnosticReports = pgTable("diagnostic_reports", {
  id: text("id").primaryKey(),
  receivedAt: bigint("received_at", { mode: "number" }).notNull(),
  product: text("product").notNull(),
  environment: text("environment").notNull(),
  appVersion: text("app_version").notNull(),
  regionId: text("region_id").notNull(),
  report: text("report").notNull(),
  note: text("note"),
  accountId: text("account_id")
}, (table) => [
  index("diagnostic_reports_received_at_idx").on(table.receivedAt),
  index("diagnostic_reports_account_id_idx").on(table.accountId)
]);
