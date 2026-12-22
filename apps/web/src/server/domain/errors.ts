type DomainErrorCode = "not_found" | "forbidden" | "invalid" | "conflict" | "too_large" | "unsupported" | "unavailable";

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export const notFound = (what: string) => new DomainError("not_found", `${what} not found`);
export const forbidden = (message: string) => new DomainError("forbidden", message);
export const invalid = (message: string) => new DomainError("invalid", message);
export const conflict = (message: string) => new DomainError("conflict", message);
export const tooLarge = (message: string) => new DomainError("too_large", message);
export const unsupported = (message: string) => new DomainError("unsupported", message);
export const unavailable = (message: string) => new DomainError("unavailable", message);

export function httpStatus(error: DomainError): number {
  return { not_found: 404, forbidden: 403, invalid: 400, conflict: 409, too_large: 413, unsupported: 415, unavailable: 503 }[error.code];
}
