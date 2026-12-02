/**
 * The Tab's `MAX_GRANT_KEY_LIFETIME`: a granted key lives at most this many
 * days. One place for both sides: the server's `PRACTICE_KEY_DAYS` cap and
 * default (`practiceConfig.ts`), and the browser's quiet renewal, which
 * never tries to renew a key that ended longer ago (the server would not
 * renew it, and would take the request as a new phone's). No imports, so
 * browser code may use it.
 */
export const MAX_KEY_DAYS = 7
