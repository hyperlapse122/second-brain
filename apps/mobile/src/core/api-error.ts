/** Why a request failed. `status` is null when no response arrived. */
export interface ApiFailure {
  status: number | null;
  code: string;
  message: string;
}

export class ApiError extends Error implements ApiFailure {
  readonly status: number | null;
  readonly code: string;

  constructor(failure: ApiFailure) {
    super(failure.message);
    this.name = "ApiError";
    this.status = failure.status;
    this.code = failure.code;
  }
}

export const SIGNED_OUT = "signed_out";

const field = (value: unknown, key: string): unknown => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined);

/** Reads the server's `{ error: { code, message } }`, or the OAuth `{ error, error_description }`. */
export function failureFromResponse(status: number, body: unknown): ApiError {
  const error = field(body, "error");
  const code = typeof error === "string" ? error : field(error, "code");
  const message = typeof error === "string" ? field(body, "error_description") : field(error, "message");
  return new ApiError({
    status,
    code: typeof code === "string" ? code : `http_${status}`,
    message: typeof message === "string" ? message : `HTTP ${status}`,
  });
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError({ status: null, code: "network", message: error instanceof Error ? error.message : "Network request failed" });
}

/** True when the same request can succeed later. The others fail the same way again. */
export function isRetryable({ status, code }: ApiFailure): boolean {
  if (status === null) return code === "network";
  return status === 408 || status === 429 || status >= 500 || code === "unavailable" || code === "internal";
}

export const isSignedOut = (failure: ApiFailure): boolean => failure.code === SIGNED_OUT || failure.status === 401;

export function userMessage(failure: ApiFailure): string {
  if (failure.code === "network") return "서버에 연결하지 못했어요. 네트워크를 확인해 주세요.";
  if (isSignedOut(failure)) return "로그인이 만료됐어요. 다시 로그인해 주세요.";
  if (failure.status === 403) return "이 작업을 할 권한이 없어요.";
  if (failure.status === 404) return "찾을 수 없어요. 삭제되었거나 접근할 수 없는 항목이에요.";
  if (failure.status === 409 || failure.code === "conflict") return "방금 다른 곳에서 바뀌었어요. 확인하고 다시 시도해 주세요.";
  if (failure.status === 413 || failure.code === "too_large") return "보내기에는 너무 커요.";
  if (failure.status === 415 || failure.code === "unsupported") return "서버가 읽을 수 없는 파일이에요. 지원하지 않는 형식이거나, 암호가 걸렸거나, 손상됐어요.";
  if (failure.status === 429) return "요청이 많아요. 잠시 뒤에 다시 시도해 주세요.";
  if (isRetryable(failure)) return "서버에 문제가 있어요. 잠시 뒤에 다시 시도해 주세요.";
  return failure.message;
}
