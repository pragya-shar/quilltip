/**
 * Errors thrown by the browser tab modules. Expected outcomes of a tab tip
 * (a ledger mismatch, a missing key) are returned as typed results by
 * `signTabTip`, not thrown; these errors cover broken environments and
 * invalid calls.
 */
export type TabClientErrorCode =
  /** IndexedDB is missing, blocked, or failed. */
  | 'STORAGE_UNAVAILABLE'
  /** No key: no secure random source, or every WebCrypto attempt failed. */
  | 'CRYPTO_UNAVAILABLE'
  /**
   * This browser cannot make or store a protected (non-extractable) key, so
   * it gets no quick-tip key and tips from the wallet. Trying again does not
   * help. `generate` gives it with `whenNoProtectedKey: 'reject'` (#764).
   */
  | 'PROTECTED_KEY_UNSUPPORTED'
  /** The session key record is not in this browser. */
  | 'KEY_NOT_FOUND'
  /** The caller passed a malformed value. */
  | 'INVALID_INPUT'
  /** An accepted tip does not extend the local ledger. */
  | 'LEDGER_CONFLICT'
  /** No Tab contract is configured for this network. */
  | 'NOT_CONFIGURED'

export class TabClientError extends Error {
  readonly code: TabClientErrorCode
  /**
   * Plain facts for a report, such as each failed attempt's step and error
   * name. Never key material.
   */
  readonly detail: readonly string[]

  constructor(
    code: TabClientErrorCode,
    message: string,
    cause?: unknown,
    detail: readonly string[] = []
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'TabClientError'
    this.code = code
    this.detail = detail
  }
}

export function isTabClientError(value: unknown): value is TabClientError {
  return value instanceof TabClientError
}
