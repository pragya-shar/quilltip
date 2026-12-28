import type { PasskeyBackupSummary } from '@/lib/passkey/backupAnswers'

/** With two passkeys, in place of the only-passkey sentence. */
export const EITHER_PASSKEY =
  'Either of your passkeys opens your balance on Stellar testnet. If you lose both, the balance cannot be recovered.'
/** The backup is on the account and was not used to sign in yet: no promise
 * rests on it. */
export const UNTESTED_BACKUP =
  'Test your backup passkey before you count on it.'
/** While a removal is open. Another passkey may act on Stellar testnet, so
 * nothing here says the person's own is the only one. */
const STILL_OPEN =
  'Another passkey may still be able to move your balance on Stellar testnet.'

const closed = (s: PasskeyBackupSummary) =>
  s.state === 'closed_removal' || s.state === 'closed_outside'

/** The sentence about money for these passkeys. Null: one passkey, or nothing
 * known, and the only-passkey sentence stands. */
export function passkeysSentence(
  s: PasskeyBackupSummary | null
): string | null {
  if (!s || s.state === 'one') return null
  if (s.state === 'two') return EITHER_PASSKEY
  if (s.state === 'unproven') return UNTESTED_BACKUP
  if (s.closedMode === 'wait') return STILL_OPEN
  return `${STILL_OPEN} ${
    s.state === 'closed_removal'
      ? 'Finish removing it.'
      : 'Check your passkeys.'
  }`
}

/** The row's second line. */
export function rowLine(s: PasskeyBackupSummary): string {
  if (closed(s) && s.closedMode === 'wait')
    return s.state === 'closed_removal' ? 'Removing a passkey' : 'Being checked'
  switch (s.state) {
    case 'one':
      return s.addEnabled ? '1 passkey · Add a backup' : '1 passkey'
    case 'unproven':
      return '2 passkeys · Test your backup'
    case 'two':
      return '2 passkeys'
    case 'closed_removal':
      return 'Finish removing a passkey'
    case 'closed_outside':
      return 'Check your passkeys'
  }
}
