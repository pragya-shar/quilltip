/**
 * The code a session too old for a change gets (`freshSession.ts`). Its
 * own module, with nothing imported, so the client can read the same
 * definition (shell/confirmYou.ts) without loading server code.
 */
export const SIGN_IN_AGAIN = 'SIGN_IN_AGAIN'
