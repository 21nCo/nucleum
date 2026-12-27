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
 *
 * A report linked to an account is written and checked against that account in
 * one transaction, which keeps nothing when the account is gone, cannot be
 * checked or the save is interrupted. The account purge locks the table before
 * it deletes, so it waits for a row still being written; a row written after
 * the purge fails the check. Hence the write comes before the check.
 */
export function createDiagnosticReportStore(
  database: () => Adapter
): ExpiringDiagnosticReportStore {
  return {
    async save({ receivedAt, ...report }, accountExists) {
      const { accountId } = report;
      const row = {
        model: DIAGNOSTIC_REPORTS_MODEL,
        data: { ...report, id: randomUUID(), receivedAt: receivedAt.getTime() }
      };
      if (accountId === null) {
        await database().create(row);
        return;
      }
      await database().transaction(async (trx) => {
        await trx.create(row);
        if (!(await accountExists(accountId))) {
          throw new Error("The account of the diagnostic report no longer exists");
        }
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
