/** How long a sign-out waits for the server before it ends on this device
 * (shell/signOut/thisDevice.ts). A module of its own, so the password reset
 * waits as long without loading the sign-out. */
export const SIGN_OUT_SERVER_LIMIT_MS = 4_000
