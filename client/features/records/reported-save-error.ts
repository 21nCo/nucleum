/**
 * A failed save whose error the caller already showed the user, so a title
 * field that catches it keeps the typed name without a second notice.
 */
export class ReportedSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportedSaveError";
  }
}

/** A save that was not sent, because the stored value changed elsewhere; the edit stays on screen. */
export class ChangedElsewhereError extends ReportedSaveError {}

/** A save the server turned down for good, which the person may want to change and send again. */
export class RefusedSaveError extends ReportedSaveError {}

/** For a save nobody waits for: the person has seen the notice, other errors go on. */
export function ignoreReportedSaveError(error: unknown) {
  if (!(error instanceof ReportedSaveError)) throw error;
}
