/**
 * Structured errors that cross every boundary (adapter → engine → UI, and
 * content script → background over message passing).
 */

export type ErrorCode =
  | 'rate_limited'
  | 'auth_required'
  | 'account_mismatch'
  | 'not_found'
  | 'not_owner'
  | 'network'
  | 'page_unavailable'
  | 'unexpected_platform'
  | 'forbidden'
  | 'edit_refused'
  | 'verification_failed'
  | 'unsupported'
  | 'permission_required'
  | 'confirmation_required'
  | 'canceled'
  | 'invalid_request'
  | 'unknown';

export interface ErrorInfo {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  at: string;
}

export interface SerializedError {
  name: 'PlatformError';
  code: ErrorCode;
  message: string;
  retryAfterMs: number | null;
  detail: string | null;
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(['rate_limited', 'network', 'page_unavailable', 'verification_failed']);

export class PlatformError extends Error {
  readonly code: ErrorCode;
  readonly retryAfterMs: number | null;
  readonly detail: string | null;

  constructor(code: ErrorCode, message: string, opts: { retryAfterMs?: number | null; detail?: string | null; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'PlatformError';
    this.code = code;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.detail = opts.detail ?? null;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.code);
  }

  toJSON(): SerializedError {
    return { name: 'PlatformError', code: this.code, message: this.message, retryAfterMs: this.retryAfterMs, detail: this.detail };
  }

  static is(value: unknown): value is PlatformError {
    return value instanceof PlatformError;
  }

  /** Normalise any thrown value into a PlatformError. */
  static from(value: unknown): PlatformError {
    if (value instanceof PlatformError) return value;
    if (isSerializedError(value)) return deserializeError(value);
    if (value instanceof Error) {
      if (value.name === 'AbortError') return new PlatformError('canceled', 'Operation canceled.', { cause: value });
      if (value.name === 'TypeError' && /fetch|network/i.test(value.message)) {
        return new PlatformError('network', 'Network request failed.', { cause: value });
      }
      return new PlatformError('unknown', value.message || 'Unknown error.', { cause: value });
    }
    return new PlatformError('unknown', typeof value === 'string' ? value : 'Unknown error.');
  }
}

export function isSerializedError(value: unknown): value is SerializedError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { name?: unknown }).name === 'PlatformError' &&
    typeof (value as { code?: unknown }).code === 'string'
  );
}

export function serializeError(err: unknown): SerializedError {
  return PlatformError.from(err).toJSON();
}

export function deserializeError(s: SerializedError): PlatformError {
  return new PlatformError(s.code, s.message, { retryAfterMs: s.retryAfterMs, detail: s.detail });
}

export function toErrorInfo(err: unknown, at: string): ErrorInfo {
  const e = PlatformError.from(err);
  return { code: e.code, message: e.message, retryable: e.retryable, at };
}
