/**
 * What a caller is told when a passkey step is refused: a code and one fixed
 * sentence per code. Nothing else reaches the caller or a log line: a
 * development deployment returns thrown text and log lines to its caller, so
 * a library's error text (origins, ids, lengths) stays on the server.
 */
export const PASSKEY_MESSAGES = {
  ACCOUNTS_PAUSED: 'New accounts are paused. Try again later.',
  ALREADY_SIGNED_IN: 'You are signed in already, so no new account was made.',
  CHALLENGE_EXPIRED: 'Start again: that request has ended.',
  CHALLENGE_NOT_FOUND: 'Start again: that request has ended.',
  CHALLENGE_USED: 'Start again: that request was already used.',
  CREDENTIAL_IN_USE: 'That passkey is already in use.',
  NOT_SIGNED_IN: 'Sign in first.',
  ORIGIN_NOT_ALLOWED: 'Passkeys are not allowed on this page.',
  PASSKEY_BUSY:
    'Passkeys are busy right now, so no passkey was made. Nothing was sent. You can try again in a few minutes.',
  PASSKEY_BUSY_NETWORK:
    'No new account can be made from this network right now, so no passkey was made. Nothing was sent.',
  PASSKEY_NETWORK_FULL:
    'No new account can be made from this network right now. This device saved a passkey for Quilltip that cannot sign in. You can delete it from your passwords.',
  PASSKEY_BUSY_REQUESTS:
    'Many passkey requests are coming from this network right now, so no passkey was made. Nothing was sent. You can try again in a few minutes.',
  PASSKEY_EXISTS: 'This account already has a passkey.',
  PASSKEY_FAILED: 'That did not go through. Nothing was created.',
  PASSKEY_INVALID: 'That passkey response could not be read.',
  PASSKEY_NO_ACCOUNT: 'This passkey is not linked to a Quilltip account.',
  PASSKEY_NOT_RECOGNIZED: 'That passkey is not recognized.',
  PASSKEY_NOT_VERIFIED:
    'That passkey could not be checked. Nothing was created.',
  PASSKEY_UNAVAILABLE: 'Passkeys are not set up here.',
  PASSKEY_PROOF_NEEDED:
    'Sign in with your password to add a passkey to this account.',
  PASSWORD_NOT_ACCEPTED: 'That password is not right, so no passkey was added.',
  RATE_LIMITED: 'Too many tries. Wait a minute.',
  SIGN_IN_AGAIN: 'Sign in again to add a passkey.',
  WALLET_NOT_VERIFIED:
    'This account has a linked wallet that is not verified, so a passkey cannot be added.',
} as const

export type PasskeyCode = keyof typeof PASSKEY_MESSAGES

export function isPasskeyCode(code: unknown): code is PasskeyCode {
  return (
    typeof code === 'string' &&
    Object.prototype.hasOwnProperty.call(PASSKEY_MESSAGES, code)
  )
}
