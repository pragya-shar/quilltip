import type { PasskeyBackupSummary } from '@/lib/passkey/backupAnswers'

const STATES: readonly string[] = [
  'one',
  'unproven',
  'two',
  'closed_removal',
  'closed_outside',
] satisfies PasskeyBackupSummary['state'][]

/** The profile's `passkeyBackup`, or null: a backend that does not send it, or
 * a state this page does not know. */
export function passkeySummary(value: unknown): PasskeyBackupSummary | null {
  const s = value as PasskeyBackupSummary | null | undefined
  return s && STATES.includes(s.state) ? s : null
}
