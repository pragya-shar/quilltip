/**
 * The wallet a writer's earnings go to: whether this account can confirm
 * one, which one it has, and the words the Pocket and the write desk show
 * around it. Pure: no React, no wallet, no network.
 *
 * Confirming signs a short message with the wallet
 * (`convex/walletLink.ts`): no money moves and no fee is paid. One
 * verified account per address on a network. A passkey account's address
 * is the account itself and never changes, so it is never offered here.
 *
 * Replacing the wallet changes where tips go for articles whose tips are
 * turned on from then. An article already registered to the old address
 * pauses (`lib/drafts/tipsRegistrar.ts`, `paused`), and turning its tips
 * on again is refused (`convex/chain/articles.ts`, ALREADY_REGISTERED).
 * Its tips step moves it to the new address: the old address proposes the
 * move, the new one accepts it (Core `propose_author`, `accept_author`).
 * Confirming the old address again resumes it too. Without the old wallet
 * those articles cannot take tips for now. Earnings already settled for the old address
 * stay held in the balance contract for that address only
 * (`contracts/tab`, `claim` pays its recipient and no one else), so
 * nothing is lost.
 */
import { shortAddress } from '@/lib/payments/format'
import { StepError, type StepFailure } from '@/lib/addMoney/services'
import { failureView, type FailureView } from '@/lib/addMoney/failures'

export type EarningsWalletState =
  /** The account or its kind has not answered yet. */
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  /** A passkey account: its own address receives, and cannot change. */
  | { kind: 'passkey'; address: string | null }
  /** No confirmed wallet on this network. */
  | { kind: 'none' }
  | { kind: 'confirmed'; address: string }

/**
 * From the account's reading (`address`: its verified address on this
 * network; `userId` null while signed out) and whether it is a passkey
 * account (null until known).
 */
export function earningsWalletState(
  reading: { userId: string | null; address: string | null } | undefined,
  passkey: boolean | null
): EarningsWalletState {
  if (reading === undefined) return { kind: 'loading' }
  if (!reading.userId) return { kind: 'signed-out' }
  // A passkey account's verified address is a contract (C…) address.
  if (passkey === true || reading.address?.startsWith('C'))
    return { kind: 'passkey', address: reading.address }
  if (passkey === null) return { kind: 'loading' }
  return reading.address
    ? { kind: 'confirmed', address: reading.address }
    : { kind: 'none' }
}

/** The button that opens the sheet, by state; null where none is offered. */
export function earningsWalletAction(
  state: EarningsWalletState
): string | null {
  if (state.kind === 'none') return CONFIRM_WALLET_LABEL
  if (state.kind === 'confirmed') return CHANGE_WALLET_LABEL
  return null
}

export const CONFIRM_WALLET_LABEL = 'Confirm your earnings wallet'
export const CHANGE_WALLET_LABEL = 'Change wallet'

/** The line in "Your earnings" saying where they go, or null. */
export function earningsGoTo(state: EarningsWalletState): string | null {
  if (state.kind === 'confirmed')
    return `Your earnings go to ${shortAddress(state.address)}.`
  if (state.kind === 'none')
    return 'Tips need a wallet for your earnings. Confirm one here. No money moves when you confirm.'
  return null
}

export const WALLET_WORDS = {
  /** The first step, with no wallet confirmed yet. */
  intro: (network: string) =>
    `Your earnings go to a ${network} wallet you confirm. Confirming signs a short message in your wallet. No money moves and there is no fee.`,
  /** The first step of a change. */
  change: (address: string, network: string) =>
    `Your earnings go to ${shortAddress(address)}. You can confirm another ${network} wallet instead.`,
  /** What a change does, said before any wallet is asked. The account has
   * one wallet: the balance it tips from is the old wallet's too. */
  changeEffects: (address: string, balance = false) => [
    'Articles you turn tips on for from now pay the wallet you confirm.',
    `Articles that already take tips for ${shortAddress(address)} pause. Each one moves to your new wallet from its tips step, which ${shortAddress(address)} confirms first. Or confirm ${shortAddress(address)} again here.`,
    `Earnings already held for ${shortAddress(address)}, and tips on their way to it, stay held for it. They are safe.`,
    ...(balance
      ? [
          `Your balance stays with ${shortAddress(address)}, and shows none until you confirm ${shortAddress(address)} again.`,
        ]
      : []),
  ],
  /** Said with the effects, with a Get help link after it. */
  lostWallet: (address: string) =>
    `If you no longer have ${shortAddress(address)}, those articles cannot take tips again for now.`,
  /** A withdrawal of the balance is under way: no change until it ends. */
  closing: (address: string) =>
    `Your balance is being withdrawn to ${shortAddress(address)}. You can change your wallet once that withdrawal is done.`,
  choose: 'Choose a wallet',
  chooseAnother: 'Choose another wallet',
  pickerTitle: (network: string) => `Confirm a ${network} wallet`,
  /** The step that asks the wallet to sign. */
  link: 'This confirms the wallet is yours. No money moves. Your wallet asks you to sign a short message that links',
  linkTail: 'to your Quilltip account for your earnings.',
  confirm: 'Confirm wallet',
  linking: 'Approve the message in your wallet. No money moves.',
  same: (address: string) =>
    `${shortAddress(address)} is already your earnings wallet. Nothing changed.`,
  /** Done, from the account's own read back. */
  done: (address: string, network: string) =>
    `Your earnings now go to ${shortAddress(address)} on ${network}.`,
  doneNextWrite: 'Press Done to see what the article’s tips step shows now.',
  /** After a change from `previous`, or a first wallet (null). */
  doneNextPocket: (previous: string | null) =>
    previous
      ? `Articles you turn tips on for from now pay this wallet. Articles set up for ${shortAddress(previous)} stay paused until you move each one from its tips step, or confirm ${shortAddress(previous)} again.`
      : 'To get tips on an article, open it on your write desk and turn its tips on.',
  /** The account has not shown the new wallet after a while. */
  readingSlow:
    'Your wallet is confirmed. Your account is taking longer than usual to show it. You can close this: your Pocket names the wallet once it does.',
  /** A passkey account: no wallet is confirmed for it. */
  passkey:
    'Your earnings go to your passkey account. Its address is part of your account and does not change, so there is no wallet to confirm.',
  signedOut: 'Sign in to confirm the wallet for your earnings.',
  /** Declined in the wallet: the writer's choice, no error. */
  nothingLinked: 'Nothing was linked. Your earnings wallet is as it was.',
  elsewhere:
    'No wallet can connect in this browser. Confirm your earnings wallet on a device with a Stellar wallet: sign in to Quilltip there and open your Pocket. Nothing changed here.',
} as const

/**
 * A failure of the wallet or the proof as the sheet says it. The proof's
 * refusals (`ownershipErrorMessage`) already say nothing was linked; a
 * wallet failure is said as Add money says it, which ends "Nothing was
 * sent." and is just as true here. Null for the writer's own cancel.
 */
export function linkFailureView(failure: StepFailure): FailureView | null {
  if (failure.kind === 'refused')
    return { body: failure.message, action: 'choose-another' }
  return failureView(failure, { balance: null, verb: 'approve' })
}

/** An unknown error as a failure the sheet can say. */
export function asLinkFailure(error: unknown): StepFailure {
  return error instanceof StepError
    ? error.failure
    : { kind: 'refused', message: 'Your wallet was not linked. Try again.' }
}
