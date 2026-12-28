/** One line's worth, with the profile (`users.getCurrentUser`). Absent for an
 * account with nothing to show. */
export type PasskeySummary = {
  /** A backup passkey can be added now. */
  addEnabled: boolean
  state:
    | 'one'
    /** Two, and the backup was not used to sign in yet. */
    | 'unproven'
    | 'two'
    /** A removal has begun and is not finished: tipping is stopped. */
    | 'closed_removal'
    /** The same, after a change that was not made in Quilltip. */
    | 'closed_outside'
  /** `wait`: Quilltip finishes by itself, with no further approval. */
  closedMode?: 'act' | 'wait'
}

const STATES: readonly string[] = [
  'one',
  'unproven',
  'two',
  'closed_removal',
  'closed_outside',
] satisfies PasskeySummary['state'][]

/** The profile's `passkeyBackup`, or null: a backend that does not send it, or
 * a state this page does not know. */
export function passkeySummary(value: unknown): PasskeySummary | null {
  const s = value as PasskeySummary | null | undefined
  return s && STATES.includes(s.state) ? s : null
}
