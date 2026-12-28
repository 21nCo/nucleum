import { ResourceErrorCode } from "@nucleum/schema/resource-error.enum";

export class ResourceError extends Error {
  constructor(
    message: string,
    public code: ResourceErrorCode
  ) {
    super(message);
    this.name = "ResourceError";
    this.code = code;
  }
}

/** Whether DataFn refused the save's account, including when a caller wrapped the error. */
export function isAccountMismatch(error: unknown) {
  const seen = new Set<Error>();
  while (true) {
    if ((error as { code?: unknown } | null)?.code === "ACCOUNT_MISMATCH") {
      return true;
    }
    if (!(error instanceof Error) || seen.has(error)) return false;
    seen.add(error);
    error = error.cause;
  }
}
