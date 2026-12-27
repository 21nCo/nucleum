import { randomUUID } from "node:crypto";
import type { Adapter } from "@superfunctions/db";
import type { DiagnosticReportStore } from "./diagnostics-routes.js";

/** Model of the diagnostic report table in the regional sync database. */
export const DIAGNOSTIC_REPORTS_MODEL = "diagnosticReports";

/** How long a diagnostic report is kept after it was received. */
export const DIAGNOSTIC_REPORT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

/** The stored diagnostic reports of a region, with their end date. */
export interface ExpiringDiagnosticReportStore extends DiagnosticReportStore {
  /** Deletes every report received more than 90 days ago and returns how many. */
  deleteExpired(): Promise<number>;
}

/**
 * Creates the store over the regional sync database, which is opened only when
 * a report is saved or deleted. A failed save rejects with the database error,
 * whose message can quote the report and note, so callers must not log it.
 */
export function createDiagnosticReportStore(
  database: () => Adapter
): ExpiringDiagnosticReportStore {
  return {
    async save({ receivedAt, ...report }) {
      await database().create({
        model: DIAGNOSTIC_REPORTS_MODEL,
        data: { ...report, id: randomUUID(), receivedAt: receivedAt.getTime() }
      });
    },
    deleteExpired: async () =>
      database().deleteMany({
        model: DIAGNOSTIC_REPORTS_MODEL,
        where: [{
          field: "receivedAt",
          operator: "lt",
          value: Date.now() - DIAGNOSTIC_REPORT_RETENTION_MS
        }]
      })
  };
}

/** Deletes the reports, with their notes, that an account sent while signed in. */
export async function deleteAccountDiagnosticReports(
  database: Adapter,
  accountId: string
): Promise<void> {
  await database.deleteMany({
    model: DIAGNOSTIC_REPORTS_MODEL,
    where: [{ field: "accountId", operator: "eq", value: accountId }]
  });
}

/**
 * Hourly cron step: deletes the region's expired reports and logs how many. A
 * failure is logged and rethrown, so the cron invocation is reported as failed.
 */
export async function runScheduledDiagnosticReportCleanup(
  store: Pick<ExpiringDiagnosticReportStore, "deleteExpired">,
  logger: Record<"info" | "error", (message: string, context?: Record<string, unknown>) => void>
): Promise<void> {
  try {
    const deleted = await store.deleteExpired();
    logger.info("nucleus account expired diagnostic reports deleted", { deleted });
  } catch (error) {
    logger.error("nucleus account diagnostic report cleanup failed", { error });
    throw error;
  }
}
