/**
 * A writer withdraws their earnings with their own wallet (`Tab.claim`)
 * while Quilltip's own withdrawal is off: who is offered it, the note that
 * keeps one request in flight per browser tab, and the words of a stopped
 * step. No Stellar code here: the Pocket's earnings read this file, and
 * the live services load with the Withdraw sheet (`./live/claim`).
 *
 * The contract pays a writer's whole claimable amount to that writer's own
 * address, whoever sends the call (contracts/tab/src/contract.rs, `claim`),
 * and returns what it paid. So a second request, or Quilltip's withdrawal
 * after this one, can only find nothing left: no money goes anywhere else.
 */
import {
  StepError,
  type AddMoneyServices,
  type PreparedRequest,
  type SentRequest,
  type StepFailure,
} from '@/lib/addMoney/services'
import { failureView, type FailureView } from '@/lib/addMoney/failures'
import { OTHER_REQUEST_ENDING } from '@/lib/addMoney/words'
import { formatTokenAmount } from '@/lib/payments/money'
import { REQUEST_CANCELLED } from './askNetwork'
import type { EarningsView } from './types'
import { feeTooHighWords } from './withdrawalFee'

/** What the claim sheet needs from the world: the wallet steps of Add
 * money, unchanged, plus the claim's own prepare and the paid read. */
export type ClaimServices = Pick<
  AddMoneyServices,
  | 'wallets'
  | 'connection'
  | 'connect'
  | 'disconnect'
  | 'warm'
  | 'approve'
  | 'submit'
  | 'poll'
  | 'drop'
  | 'now'
> & {
  /**
   * Reads what the contract holds for `address` now (`claimable`) and,
   * when it is more than nothing, builds and simulates `Tab.claim` with
   * `address` as the source: no wallet is asked. `prepared` is null when
   * nothing is there to withdraw. Throws `StepError`.
   */
  prepareClaim(
    address: string
  ): Promise<{ amount: string; prepared: PreparedRequest | null }>
  /**
   * What a confirmed claim paid, in stroops, from the transaction's own
   * return value (the contract returns what it paid). Null when it cannot
   * be read. Reads only; never throws.
   */
  paid(hash: string): Promise<string | null>
  /**
   * What the contract holds for `address` now, in stroops, after a claim
   * that was refused, timed out or was never sent. The contract pays the
   * whole amount to this same address and nothing else takes from it, so
   * nothing left means that it was paid. `sent`: that claim, when it was
   * sent. "Paid": that very claim paid. An amount that is left then comes
   * only once that claim can no longer land. Null: not known yet. Reads
   * only; never throws.
   */
  earningsNow(
    address: string,
    sent?: SentRequest
  ): Promise<bigint | 'paid' | null>
}

/**
 * The server's figure of what was paid to the writer's wallet, in stroops,
 * once it is more than `before`: the read back of a confirmed claim. Null
 * until then, and while the earnings are not read.
 */
export function collectedSince(
  earnings: EarningsView,
  before: string
): string | null {
  if (earnings.status !== 'ready' || !earnings.exact) return null
  try {
    const now = BigInt(earnings.exact.collected)
    const was = BigInt(before)
    return now > was ? (now - was).toString() : null
  } catch {
    return null
  }
}

/** The claim this browser tab sent and has not seen end. */
export type SentClaim = {
  kind: 'claim'
  /** The writer's wallet address, which signs and receives. */
  address: string
  /** The transaction hash, known from the prepared request before it is
   * sent (the wallet's signed copy must match it). */
  hash: string
  /** Unix seconds: the request's time bound. */
  maxTime: number
  /** Milliseconds, ledger time minus device time when it was prepared: the
   * time bound is the ledger's, and this device's clock can be off. */
  ledgerOffset?: number
}

export type NoteStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/**
 * One note per browser tab, in session storage: a reload or a reopened
 * sheet follows the claim on its way and never asks the wallet again. It
 * holds the kind, the address, the hash and the time bound: no key, no
 * amount, nothing that confirms a payment (the network and the earnings
 * read back decide that). Written before the request is sent, cleared when
 * it ends: confirmed, refused, out of time, or not sent.
 *
 * Its own key, beside the reader's balance withdrawal
 * (`quilltip-balance-withdraw-sent`): one is the reader's balance, the
 * other the writer's earnings, two different contract calls that can be in
 * flight together in one tab. Neither flow reads the other's note.
 */
export const SENT_CLAIM_KEY = 'quilltip-earnings-claim-sent'

/** Kept here too, for a browser whose storage is blocked. */
let inPage: SentClaim | null = null

/**
 * What the server counted as paid to the wallet when each claim of this
 * page was pressed, by hash, in stroops: the read back waits for it to
 * grow. In this page only, never stored: after a reload the sheet follows
 * the claim to the network's answer and says the earnings show it once
 * read, without a figure of its own.
 */
const collectedAtPress = new Map<string, string>()

export function rememberCollected(hash: string, collected: string): void {
  collectedAtPress.set(hash, collected)
}

export function collectedAt(hash: string): string | null {
  return collectedAtPress.get(hash) ?? null
}

function sessionNotes(): NoteStorage | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

function stored(storage: NoteStorage | null): SentClaim | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(SENT_CLAIM_KEY)
    const value = raw ? (JSON.parse(raw) as Partial<SentClaim>) : null
    return value &&
      value.kind === 'claim' &&
      typeof value.address === 'string' &&
      typeof value.hash === 'string' &&
      typeof value.maxTime === 'number'
      ? {
          kind: 'claim',
          address: value.address,
          hash: value.hash,
          maxTime: value.maxTime,
          ...(typeof value.ledgerOffset === 'number'
            ? { ledgerOffset: value.ledgerOffset }
            : {}),
        }
      : null
  } catch {
    return null
  }
}

function store(storage: NoteStorage | null, note: SentClaim | null) {
  inPage = note
  if (!storage) return
  try {
    if (note) storage.setItem(SENT_CLAIM_KEY, JSON.stringify(note))
    else storage.removeItem(SENT_CLAIM_KEY)
  } catch {
    // Quota or a blocked store: the note in this page still holds.
  }
}

export function noteSentClaim(
  note: Omit<SentClaim, 'kind'>,
  storage: NoteStorage | null = sessionNotes()
): void {
  store(storage, {
    kind: 'claim',
    address: note.address,
    hash: note.hash,
    maxTime: note.maxTime,
    ...(note.ledgerOffset ? { ledgerOffset: note.ledgerOffset } : {}),
  })
}

/** Past its time bound and a minute, by the ledger's time, a request can no
 * longer land. */
const expired = (note: SentClaim, now: number) =>
  now > note.maxTime * 1000 + 60_000 - (note.ledgerOffset ?? 0)

/**
 * The note for `address`, while its time bound (and a minute) lasts.
 * Reads only: safe during a render. `sentClaim` also forgets an expired
 * one.
 */
export function peekSentClaim(
  address: string | null,
  now: number,
  storage: NoteStorage | null = sessionNotes()
): SentClaim | null {
  const note = stored(storage) ?? inPage
  if (!note || !address || note.address !== address) return null
  return expired(note, now) ? null : note
}

/** As `peekSentClaim`, and an expired note is forgotten. Not in a render. */
export function sentClaim(
  address: string | null,
  now: number,
  storage: NoteStorage | null = sessionNotes()
): SentClaim | null {
  const note = stored(storage) ?? inPage
  if (!note || !address || note.address !== address) return null
  if (expired(note, now)) {
    store(storage, null)
    return null
  }
  return note
}

export function clearSentClaim(
  hash: string,
  storage: NoteStorage | null = sessionNotes()
): void {
  const note = stored(storage) ?? inPage
  if (note?.hash === hash) store(storage, null)
}

/**
 * Sends a signed claim, noted first: the note is written before the
 * request leaves, so a reload while it is sent follows it and never asks
 * the wallet again. The hash is the prepared one (the wallet's signed copy
 * must match it). A send refused before the network took it leaves
 * nothing to follow, so its note is cleared; live, a send that may have
 * reached the network returns its hash rather than throwing.
 */
export async function sendNotedClaim(input: {
  address: string
  preparedHash: string | null
  maxTime: number
  /** See `SentClaim.ledgerOffset`. */
  ledgerOffset?: number
  submit: () => Promise<string>
  storage?: NoteStorage | null
}): Promise<string> {
  const storage = input.storage === undefined ? sessionNotes() : input.storage
  const { address, maxTime, ledgerOffset } = input
  const note = (hash: string) =>
    noteSentClaim({ address, hash, maxTime, ledgerOffset }, storage)
  const noted = input.preparedHash
  if (noted) note(noted)
  let hash: string
  try {
    hash = await input.submit()
  } catch (error) {
    if (noted) clearSentClaim(noted, storage)
    throw error
  }
  if (hash !== noted) {
    if (noted) clearSentClaim(noted, storage)
    note(hash)
  }
  return hash
}

/** How long the read of what a confirmed claim paid may take: past it, the
 * step goes on without it. */
export const AFTER_CONFIRM_READ_MS = 5_000

/** How long reading the contract and building the request may take before
 * the sheet says Stellar testnet did not answer. */
export const PREPARE_MS = 30_000

/** Said when reading the contract or building the request takes longer
 * than `PREPARE_MS`; the failure view adds that nothing was sent. */
export const NO_ANSWER = 'Stellar testnet did not answer in time.'

/**
 * `work`'s answer, or a refusal (`NO_ANSWER`) once `ms` pass: a prepare
 * that hangs never leaves the sheet waiting for ever. A late answer is
 * dropped by the caller.
 */
export function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new StepError({ kind: 'refused', message: NO_ANSWER })),
      ms
    )
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** Quilltip's own withdrawal came on while the sheet was open: nothing is
 * sent, and the earnings offer Quilltip's way instead. Said before the wallet
 * is asked and after it has signed; the failure view adds that no money was
 * sent. Never said while that withdrawal is not read. */
export const SERVER_WITHDRAWAL_ON =
  'Quilltip can withdraw your earnings for you now. Close this and withdraw from your earnings.'

/**
 * Asks the wallet to sign the claim, then asks again whether Quilltip's
 * own withdrawal is still off: a claim signed while it came on is dropped,
 * never sent, and refused with `SERVER_WITHDRAWAL_ON`. A request that is no
 * longer current (cancelled, the sheet left, or its writer not known to be
 * here) is dropped too, and the answer is null. The contract pays once either way; this keeps the
 * writer's fee and the sheet's words true.
 */
export async function approveWhileOff<S>(input: {
  approve: () => Promise<S>
  drop: (signed: S) => void
  allowed: () => boolean
  current: () => boolean
}): Promise<S | null> {
  const signed = await input.approve()
  if (!input.current()) {
    input.drop(signed)
    return null
  }
  if (!input.allowed()) {
    input.drop(signed)
    throw new StepError({
      kind: 'refused',
      message: SERVER_WITHDRAWAL_ON,
      retry: false,
    })
  }
  return signed
}

/** While Stellar testnet is asked what became of the earnings, after a
 * request that did not go through as far as this page saw. */
export const CHECKING_EARNINGS = 'Checking your earnings on Stellar testnet.'

/** The same, once it takes long. */
export const STILL_CHECKING_EARNINGS =
  'Still checking your earnings on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether they were paid. You can wait, or close this. If they were paid, the money went to your wallet.'

/** The contract holds nothing for the writer any more: another request paid
 * it, from another tab or device. */
export const EARNINGS_PAID_ALREADY =
  'These earnings were already paid to your wallet. Stellar testnet shows nothing left to withdraw.'

/** What the contract holds for the writer, as just read. */
export const earningsReady = (stroops: bigint) =>
  `Stellar testnet shows ${formatTokenAmount(stroops.toString())} ready for you to withdraw.`

/**
 * What the sheet says once Stellar testnet has answered what is left
 * (`left`, stroops), after a claim that ended without paying as far as this
 * page saw.
 */
export function claimOutcomeView(
  end: 'failed' | 'expired',
  left: bigint
): FailureView {
  if (left > BigInt(0))
    return {
      body: `${end === 'failed' ? 'This did not go through.' : 'This timed out.'} ${earningsReady(left)} You can try again.`,
      action: 'try-again',
    }
  return {
    body:
      end === 'failed'
        ? `${EARNINGS_PAID_ALREADY} ${OTHER_REQUEST_ENDING}`
        : EARNINGS_PAID_ALREADY,
    action: 'none',
  }
}

/** After a request the writer did not approve, when nothing is left. */
export const CANCELLED_AND_PAID: FailureView = {
  body: `${REQUEST_CANCELLED} ${EARNINGS_PAID_ALREADY}`,
  action: 'none',
}

/**
 * What a step that stopped before the network had the request says in the
 * claim sheet, and what the writer can do next. Declining in the wallet is
 * the writer's choice (`null`). A request that the network refused, or that
 * ran out of time, says nothing of the earnings by itself: the contract is
 * read first (`claimOutcomeView`).
 */
export function claimFailureView(
  failure: Exclude<StepFailure, { kind: 'failed' | 'expired' }>,
  now?: number
): FailureView | null {
  switch (failure.kind) {
    case 'fee-too-high':
      return { body: feeTooHighWords('earnings', failure), action: 'try-again' }
    default:
      return failureView(failure, { balance: null, verb: 'approve', now })
  }
}
