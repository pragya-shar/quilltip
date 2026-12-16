import { tokenPair } from '@/lib/payments/store'

/**
 * Whether this page holds a session: its stored session token, the one the
 * page's Convex client sends. Read at the tap, with nothing awaited, so it
 * is known while the page's sign-in state still loads. A page that holds
 * one makes no passkey account (`ALREADY_SIGNED_IN`).
 */
export const signedInHere = (): boolean => tokenPair() !== null
