export type ErrorCode =
  | "bad_request"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "duplicate"
  | "overlap"
  | "unsupported_file"
  | "too_large"
  | "invalid_state"
  | "payment_required";

const HTTP: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  duplicate: 409,
  overlap: 409,
  unsupported_file: 415,
  too_large: 413,
  invalid_state: 409,
  payment_required: 402,
};

/** Structured, user-facing error with an actionable message. */
export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
  }
  get status() {
    return HTTP[this.code];
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, details: this.details ?? null } };
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}
