/**
 * What the server says about the passkeys of the signed-in person's own
 * account. The answers are groups: many server codes, one thing a person can
 * do or read.
 */

/** Why an unfinished removal is not finished, as read at that moment. */
export type UnfinishedVariant =
  /** Every other passkey is gone: only the person's own is left. */
  | 'only_stay_key'
  /** Another passkey can still act on Stellar testnet. */
  | 'other_rule_active'
  /** The account could not be read. */
  | 'chain_unreadable'

export type PasskeyAnswer =
  /** Approved, waiting its turn or confirming. Nothing to press. */
  | { kind: 'waiting' }
  | { kind: 'needs_test' }
  | { kind: 'done'; action: 'add' | 'remove'; onlyStayKeyVerified: boolean }
  /** `totalToday` includes the steps already done. `doneCount: 0` is the plan
   * before the first approval. */
  | {
      kind: 'next_step'
      doneCount: number
      totalToday: number
      remainingTomorrow: number
      nextUsesEndDate: boolean
    }
  /** Nothing changed, proven. */
  | { kind: 'retry_now'; duplicate?: true; needsReconcile?: true }
  | { kind: 'retry_later' | 'retry_tomorrow'; lostStillWorks: boolean }
  | { kind: 'sign_in_again'; why: 'fresh_required' | 'session_ended' }
  | { kind: 'already_two' }
  | { kind: 'busy' }
  /** Nothing a person can do in Quilltip gets past this. */
  | { kind: 'cannot_here' }
  | {
      kind: 'unfinished_removal'
      variant: UnfinishedVariant
      /** The next step costs more today than Quilltip pays. */
      costReason: boolean
      cause: 'removal' | 'outside'
      mode: 'act' | 'wait'
    }

export type OwnPasskey = {
  /** The server's own handle for it, never the credential's id. */
  id: string
  /** This session signed in with it. */
  here: boolean
  /** It has opened this account since it was added. */
  tested: boolean
  addedAt: number
}

export type MyPasskeys = {
  addEnabled: boolean
  /** One or two. */
  passkeys: OwnPasskey[]
  /** The change that is open now; null: none. */
  now: PasskeyAnswer | null
}
