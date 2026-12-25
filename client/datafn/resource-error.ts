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

/** Whether DataFn answered that a save carries another account than the signed-in one. */
export function isAccountMismatch(error: unknown) {
  return (error as { code?: unknown } | null)?.code === "ACCOUNT_MISMATCH";
}
