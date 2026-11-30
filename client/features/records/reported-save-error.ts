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
