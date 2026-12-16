/**
 * The Tab's `MAX_GRANT_KEY_LIFETIME`: a granted key lives at most this many
 * days. One place for both sides: the server's `PRACTICE_KEY_DAYS` cap and
 * default (`practiceConfig.ts`), and the browser's quiet renewal, which
 * never tries to renew a key that ended longer ago (the server would not
 * renew it, and would take the request as a new phone's). No imports, so
 * browser code may use it.
 */
export const MAX_KEY_DAYS = 7

/**
 * A practice key renews silently, by the old key's own signature, only while
 * a passkey that controls the reader's account was last used at most this
 * many days ago (its `lastUsedAt`, which a passkey sign-in moves and a
 * renewal does not). After that the reader confirms with the passkey once:
 * until then the request is not a renewal (with `renewOnly` it is refused;
 * without it, it needs a passkey session), and after the passkey sign-in
 * the same request renews again.
 */
export const RENEWAL_PASSKEY_DAYS = 30
