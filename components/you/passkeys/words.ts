import type { BackupAnswer } from '@/lib/passkey/backupAnswers'

/**
 * Every sentence for an answer of the server, in one place: twelve in all. An
 * unfinished removal, and the next step of one, are built from the parts of
 * `UNFINISHED`.
 *
 * Three rules hold for each of them. None says money is safe. "Only your
 * passkey can move money" is said only from an answer that proved it. The
 * first sentence of a screen that is about money or its cost names Stellar
 * testnet.
 */
export const ANSWERS = {
  waiting:
    'Your approval is in. Quilltip finishes this by itself, and you can close this.',
  stay: 'Stay here.',
  test: 'Use your backup passkey once, so you know it opens this account.',
  removed: 'The passkey is removed.',
  unchanged: 'This did not go through, and nothing changed.',
  same: 'This passkey is already on your account. Save the backup in another password manager or on another device.',
  notNow: 'Quilltip cannot do this right now, and nothing changed.',
  signIn:
    'Sign out, then sign in with a passkey you still have, here or on another device.',
  two: 'This account has two passkeys already. Remove one before you add another.',
  cannot:
    'Quilltip cannot change the passkeys of this account, or confirm that a lost one is gone. Write to us about it.',
  unfinished: 'The removal is not finished.',
  unclear:
    'Quilltip cannot say yet what happened. Check again before you try once more.',
} as const

export type AnswerWords = keyof typeof ANSWERS

/** Proven in the answer that says it, never remembered. */
export const ONLY_YOURS =
  'Only your passkey can move money from this account on Stellar testnet now.'

type Unfinished = Extract<BackupAnswer, { kind: 'unfinished_removal' }>

export const UNFINISHED = {
  only_stay_key: {
    removal: `${ONLY_YOURS} Quilltip sends nothing from it until the removal is finished.`,
    outside: `${ONLY_YOURS} Quilltip sends nothing from it until this is checked.`,
  },
  other_rule_active: {
    removal:
      'A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip.',
    outside:
      'The passkeys of this account changed outside Quilltip. Another one may be able to move money from it on Stellar testnet.',
  },
  chain_unreadable: {
    removal:
      'We could not check this account. A passkey you asked to remove may still work.',
    outside: 'We could not check this account. Another passkey may still work.',
  },
  /** In place of `other_rule_active`, where Quilltip can remove it. */
  added:
    'A passkey was added to this account outside Quilltip. It can move your money on Stellar testnet.',
  cost: 'The next step costs more on Stellar testnet today than Quilltip pays.',
  later: 'Try again later.',
  byItself: 'Quilltip finishes this by itself.',
} as const

/** Why tipping is on hold, and whether the person has anything to do. Where
 * the cost is no reason to wait, the button below is the next step. */
export function unfinishedLine(a: Unfinished): string {
  return [
    a.cause === 'removal' ? ANSWERS.unfinished : null,
    UNFINISHED[a.variant][a.cause],
    a.costReason ? UNFINISHED.cost : null,
    a.mode === 'wait'
      ? UNFINISHED.byItself
      : a.costReason
        ? UNFINISHED.later
        : null,
  ]
    .filter(Boolean)
    .join(' ')
}

/** Added where nothing changed for a person who lost a device: that is not
 * good news to them. */
export const LOST_STILL_WORKS = 'The lost passkey still works.'
export const TRY_LATER = 'Try again later.'
export const TRY_TOMORROW = 'Try again tomorrow.'

/** Said once a passkey is added. A password manager is no such tool: it keeps
 * a passkey, and changes nothing on the account. */
export const ONLY_HERE =
  'Add or remove passkeys only here, in Quilltip. Changing this account on Stellar testnet with another tool can lock you out for good.'

/** Said before a passkey is added. */
export const BEFORE_ADDING = {
  apart:
    'Save the backup on another device or in another password manager. For another device, sign in there with this passkey and add it there.',
  control:
    'If you lose a device, remove its passkey at once. Until then, someone who can unlock it can move your money on Stellar testnet or lock you out.',
  asks: 'Your device asks you four times, the last time to test the backup.',
} as const

/** Said while a step of a removal is on its way and another one follows. */
export const NEXT_STEP = {
  heading: (step: number, of: number) => `Step ${step} of ${of} is on its way`,
  comes: (step: number) => `Step ${step} comes next.`,
  /** It was approved here, and the account asks for it once more. */
  again: 'This step did not go through. Approve it again.',
} as const

/** Said before a passkey is removed: `effect` and `limit` of a lost one, the
 * `added` pair of one that was added outside Quilltip. */
export const BEFORE_REMOVING = {
  effect:
    'The lost passkey is signed out everywhere, and tipping is on hold until it is removed.',
  limit: (oneStep: boolean) =>
    `${oneStep ? 'Until then' : 'Until every step is done'}, someone with that unlocked device can still move money on Stellar testnet, outside Quilltip.`,
  addedEffect:
    'This removes only what was added outside Quilltip. Your own passkeys stay.',
  addedLimit: (oneStep: boolean) =>
    `${oneStep ? 'Until it is removed' : 'Until every step is done'}, that passkey can still move your money on Stellar testnet.`,
  once: 'You approve this once, with the passkey you signed in with.',
  /** The exact line for a removal of more than one step. */
  inOneGo: (n: number) =>
    `Finish all ${n} steps in one go. If you stop, a later step can cost more and may have to wait.`,
  tomorrow: (n: number) =>
    n === 1
      ? 'One more step can only be done tomorrow.'
      : `${n} more steps can only be done tomorrow.`,
  endDate:
    'This step ends the passkey in about 3 minutes, because it cannot be removed at once.',
} as const

export const HOME = {
  one: 'If you lose your only passkey, your balance on Stellar testnet cannot be recovered.',
  addOn: 'With a backup passkey you can still open it.',
  two: 'Either one opens your balance on Stellar testnet. If you lose both, the balance cannot be recovered.',
  addOff: 'A backup passkey cannot be added right now.',
  here: 'The passkey you signed in with',
  other: 'Your other passkey',
  unknown: 'Passkey',
  untested: 'Not tested yet',
  works: 'Your backup passkey opens this account.',
  /** After a test with a passkey that is not the backup. */
  otherUsed: 'That was not your backup passkey.',
  cancelled: 'Nothing was approved.',
  /** After it was added, where its test is refused. */
  untestable: 'It cannot be tested right now.',
  unread: 'Your passkeys could not be read.',
  /** To someone who signed in with an email and a password, and what they do:
   * with the email they would come back to this. */
  noPasskeyUsed: 'You are signed in without a passkey.',
  signOutFirst:
    'To see or change your passkeys, sign out. Then sign in with a passkey you still have, here or on another device.',
  /** In place of any word of signing out: it would lead nowhere. */
  cannotUse:
    'This browser cannot use passkeys. Open Quilltip in Safari or Chrome.',
  reading: 'Checking this account on Stellar testnet.',
} as const
