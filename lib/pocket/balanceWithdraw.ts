/**
 * A reader's own withdrawal of a closing balance once it has unlocked
 * (`Tab.withdraw`), as the balance withdraw sheet decides it. Not the
 * writer's earnings withdrawal (`./withdrawal.ts`): this one moves the
 * reader's balance back to the reader's own wallet, which signs it.
 *
 * Pure, so a test pins each rule: the sheet offers the wallet step only
 * when the balance is closing and unlocked by the same rule the balance
 * says "Unlocked" with (`withdrawUnlock`, lib/payments/format.ts), never
 * before; the amount is what the contract pays (the balance less unspent
 * practice money, which stays); and every refusal is in the reader's
 * words.
 */
import { withdrawUnlock, type WithdrawUnlock } from '@/lib/payments/format'
import { failureView, type FailureView } from '@/lib/addMoney/failures'
import { OTHER_REQUEST_ENDING } from '@/lib/addMoney/words'
import type { Reading, StepFailure } from '@/lib/addMoney/services'
import { withdrawAmount } from './withdrawAmount'
import { feeShortWords, feeTooHighWords } from './withdrawalFee'

export { withdrawAmount }

export type BalanceWithdrawState =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  /** No wallet is linked to the account on this network. */
  | { kind: 'no-wallet' }
  /**
   * Nothing is being withdrawn. `none`: no balance, or it was withdrawn
   * already. `open`, told apart by the server's own figures (`left`):
   * `own-money`, a deposit cancelled the withdrawal; `practice-only`, it
   * was withdrawn and only practice money stays, or nothing of the
   * reader's own is left in it; `empty`, nothing at all is left in it;
   * `unknown`, an answer without the gift.
   */
  | { kind: 'not-closing'; status: 'none' }
  | {
      kind: 'not-closing'
      status: 'open'
      left: 'own-money' | 'practice-only' | 'empty' | 'unknown'
    }
  /** Closing, and the unlock ledger is not reached yet. */
  | { kind: 'locked'; unlock: WithdrawUnlock }
  /**
   * Closing and unlocked. `amount`: stroops the contract pays to the
   * wallet. `stays`: stroops of practice money that stay in the balance.
   * An `amount` of "0" still has a use: the withdrawal ends and nothing is
   * sent. Practice money left, which a closing balance cannot tip (the
   * server refuses, `TAB_CLOSING`), can be tipped again; with nothing left
   * at all, it is the one way out of the closing state for a reader who
   * cannot add money, and the contract refuses new practice money until
   * it ends (`WithdrawPending`).
   */
  | { kind: 'ready'; amount: string; stays: string }

/**
 * Where the reader's withdrawal stands, from the sheet's own reading (the
 * server's balance session) and the device clock.
 */
export function balanceWithdrawState(
  reading: Reading | undefined,
  now: number
): BalanceWithdrawState {
  if (reading === undefined) return { kind: 'loading' }
  if (!reading.userId) return { kind: 'signed-out' }
  if (!reading.address) return { kind: 'no-wallet' }
  if (reading.status === 'none') return { kind: 'not-closing', status: 'none' }
  if (reading.status === 'open')
    return { kind: 'not-closing', status: 'open', left: openLeft(reading) }
  const unlock = withdrawUnlock({
    unlockLedger: reading.withdrawUnlockLedger ?? null,
    clock: reading.ledger,
    now,
  })
  if (!unlock.ready) return { kind: 'locked', unlock }
  return { kind: 'ready', ...withdrawAmount(reading) }
}

/**
 * What an open balance holds once no withdrawal is waiting, from the
 * server's balance session (`tokens[0].confirmed` and `tokens[0].gift`).
 * A paid withdrawal leaves exactly the unspent practice money: the indexer
 * sets the balance to the gift (convex/lib/chain/tabEventHandlers.ts,
 * `withdrawn`). A deposit that cancels one adds money of the reader's own
 * on top of it. So money of the reader's own means a deposit, never a
 * paid withdrawal.
 */
function openLeft(
  reading: Pick<Reading, 'confirmed' | 'gift'>
): 'own-money' | 'practice-only' | 'empty' | 'unknown' {
  if (BigInt(reading.confirmed) <= BigInt(0)) return 'empty'
  if (reading.gift === undefined) return 'unknown'
  return BigInt(reading.confirmed) > BigInt(reading.gift)
    ? 'own-money'
    : 'practice-only'
}

/** The server's prepare says the unlock ledger is not reached yet. */
export const NOT_UNLOCKED =
  'Your balance has not unlocked on Stellar testnet yet. Try again in a few minutes.'

/** No withdrawal is pending on the server any more. */
export const NO_WITHDRAWAL =
  'No withdrawal is waiting on your balance. Adding money cancels one, and a finished one leaves nothing to withdraw.'

/** Stellar testnet has no withdrawal waiting any more, while the balance
 * here still shows one: it was finished, or a deposit cancelled it (from
 * another tab or device), and the balance read is behind. */
export const NOT_WAITING_ANY_MORE =
  'No withdrawal is waiting on Stellar testnet any more. If you withdrew it, the money is in your wallet. If you added money, that cancelled it. Your balance here can take a while to show it.'

/** While the request is built, before the wallet is asked. */
export const GETTING_READY = 'Getting the withdrawal ready.'

/** The same, once it takes long. A late answer still opens the review. */
export const STILL_GETTING_READY =
  'Still getting the withdrawal ready. It is taking longer than usual. Nothing is sent until you approve it in your wallet. You can wait, or close this and open it again.'

/**
 * A withdraw request that was refused, that timed out or that the reader
 * did not approve says nothing of the withdrawal itself: another tab or
 * device can have finished it. What the sheet says of the money comes from
 * Stellar testnet (`withdrawalWaits`), and until it answers, the sheet says
 * that it is checking.
 */
export const CHECKING_WITHDRAWAL =
  'Checking your withdrawal on Stellar testnet.'

/** The same, once it takes long. */
export const STILL_CHECKING_WITHDRAWAL =
  'Still checking your withdrawal on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether it was paid. You can wait, or close this. If it was paid, the money is in your wallet.'

/** Stellar testnet shows the withdrawal still waiting. */
export const NOT_WITHDRAWN_YET =
  'Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet.'

/** The reader declined or cancelled: of this request only. */
export const REQUEST_CANCELLED =
  'This request was cancelled, so it was not sent.'

/** How long one read of the waiting withdrawal may take, and the pause
 * before the next one when it gave no answer. */
export const WAITS_READ_MS = 12_000
export const WAITS_AGAIN_MS = 3_000

/** How long that read may hold back the review of a request the reader did
 * not approve: past it, the review says only that the request was not
 * sent. */
export const CANCELLED_READ_MS = 4_000

/**
 * What the sheet says once Stellar testnet has answered whether the
 * withdrawal still waits (`waits`), after a request that ended without
 * paying as far as this page saw. Only `expired` can have paid after all.
 */
export function withdrawOutcomeView(
  end: 'failed' | 'expired',
  waits: boolean
): FailureView {
  if (waits)
    return {
      body: `${end === 'failed' ? 'This did not go through.' : 'This timed out.'} ${NOT_WITHDRAWN_YET} You can try again.`,
      action: 'try-again',
    }
  return {
    body:
      end === 'failed'
        ? `${NOT_WAITING_ANY_MORE} ${OTHER_REQUEST_ENDING}`
        : NOT_WAITING_ANY_MORE,
    action: 'none',
  }
}

/** After a request the reader did not approve, when Stellar testnet shows
 * no withdrawal waiting any more. */
export const CANCELLED_AND_NOT_WAITING: FailureView = {
  body: `${REQUEST_CANCELLED} ${NOT_WAITING_ANY_MORE}`,
  action: 'none',
}

/** Quilltip's payments are switched off, or not set up on this site. */
export const WITHDRAW_PAUSED =
  'Withdrawing is paused on Quilltip right now. Your balance is safe and stays where it is. Try again later.'

/**
 * The server's refusals of `tabs.prepareWithdraw` in the reader's words,
 * never the server's own (it names the tab and the ledger). The failure
 * view adds "No money was sent."
 */
const REFUSALS: Record<string, string> = {
  TAB_NO_WITHDRAWAL: NO_WITHDRAWAL,
  TAB_NO_ACCOUNT: NO_WITHDRAWAL,
  TAB_READER_UNVERIFIED: 'Link your wallet to your Quilltip account first.',
  TAB_ACCOUNT_OTHER_USER:
    'This wallet’s balance belongs to another Quilltip account.',
  // The indexer is behind, missing or reset.
  TAB_CHAIN_STATE_UNKNOWN:
    'Quilltip is catching up with Stellar testnet. Try again in a minute.',
  CHAIN_V2_DISABLED: WITHDRAW_PAUSED,
  CHAIN_CONFIG_MISSING: WITHDRAW_PAUSED,
  CHAIN_CONFIG_INVALID: WITHDRAW_PAUSED,
  TAB_CONFIG_INVALID: WITHDRAW_PAUSED,
  TAB_NOT_READY: WITHDRAW_PAUSED,
}

/** The codes with words of their own. */
export const WITHDRAW_REFUSAL_CODES: readonly string[] = Object.keys(REFUSALS)

export function withdrawRefusalWords(code: string): string {
  return REFUSALS[code] ?? 'Quilltip could not prepare the withdrawal.'
}

/**
 * What a stopped step says in the withdraw sheet, and what the reader can
 * do next. Declining in the wallet is the reader's choice (`null`: the
 * sheet returns to the review with one neutral line). A request that the
 * network refused speaks of itself only: `withdrawOutcomeView` says what
 * became of the withdrawal. `ends`: nothing of the reader's own is left, so
 * the request only ends it.
 */
export function withdrawFailureView(
  failure: StepFailure,
  now?: number,
  ends = false
): FailureView | null {
  switch (failure.kind) {
    case 'fee-too-high':
      return {
        body: feeTooHighWords(ends ? 'end' : 'balance', failure),
        action: 'try-again',
      }
    case 'fee-short':
      return {
        body: feeShortWords(ends ? 'end' : 'balance', failure),
        action: 'try-again',
      }
    case 'failed':
      return {
        body: `This did not go through. ${OTHER_REQUEST_ENDING}`,
        action: 'try-again',
      }
    case 'expired':
      return {
        body: 'This timed out. Stellar testnet did not confirm it in time. If it went through, your balance will show it, but that can take a while. Check before you try again.',
        action: 'try-again',
      }
    default:
      return failureView(failure, { balance: null, verb: 'approve', now })
  }
}

/** Which request a note follows: the withdrawal after the unlock
 * (`Tab.withdraw`), or its start (`Tab.withdraw_start`, ./startWithdrawal). */
export type NoteKind = 'withdraw' | 'start'

/** The withdrawal this browser tab sent and has not seen settled. */
export type SentWithdrawal = {
  /** The request it follows. Each flow follows its own kind only. */
  kind: NoteKind
  /** The reader's wallet address. */
  address: string
  /** The transaction hash, known from the prepared request before it is
   * sent (the wallet's signed copy must match it). */
  hash: string
  /** Unix seconds: the request's time bound. */
  maxTime: number
  /** It sends nothing to the wallet: it only ends the withdrawal (always
   * true for a start, which moves nothing). */
  nothingSent: boolean
  /** The account that sent it, where the sheet knows it: the balance
   * outside the sheet reads a start by its account (`peekSentStart`). */
  userId?: string
  /** A start only: when Stellar testnet confirmed it (ms), by this tab's
   * own poll. From then the note lasts `CONFIRMED_START_MS`, not to its
   * time bound: the start is a fact the balance read has yet to show. */
  confirmedAt?: number
  /** A start only: the balance has read as being withdrawn since. The note
   * then says nothing more outside the sheet, so it never speaks for a
   * later, open balance. */
  shown?: true
}

/** How long a confirmed start is held for the balance read to show it. The
 * index runs each minute; past this the page goes by the read alone, so a
 * tab that never sees the withdrawal (it was cancelled from another device
 * meanwhile) is not held for good. */
export const CONFIRMED_START_MS = 15 * 60_000

/** A note as written: a withdrawal unless it says otherwise. */
export type NoteInput = Omit<SentWithdrawal, 'kind'> & { kind?: NoteKind }

export type NoteStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/**
 * One note per browser tab, in session storage, as the Tab page keeps its
 * operation in flight (lib/tab-ui/device-memory.ts): a reload or a
 * reopened sheet follows the withdrawal (or its start) on its way and
 * never asks the wallet again. It holds the kind, the address, the hash,
 * the time bound and whether it sends anything: no key, no amount and
 * nothing that confirms a payment (the network and the balance read back
 * decide that). One balance has one request in flight at a time: a start
 * needs an open balance, a withdrawal a closing one. It is cleared when the withdrawal ends: confirmed,
 * refused, or past its time bound. Another tab has its own session: a
 * second request there is refused by the contract once the first lands.
 */
export const SENT_WITHDRAWAL_KEY = 'quilltip-balance-withdraw-sent'

/** Kept here too, for a browser whose storage is blocked. */
let inPage: SentWithdrawal | null = null

function sessionNotes(): NoteStorage | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

function stored(storage: NoteStorage | null): SentWithdrawal | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(SENT_WITHDRAWAL_KEY)
    const value = raw ? (JSON.parse(raw) as Partial<SentWithdrawal>) : null
    return value &&
      typeof value.address === 'string' &&
      typeof value.hash === 'string' &&
      typeof value.maxTime === 'number'
      ? {
          kind: value.kind === 'start' ? 'start' : 'withdraw',
          address: value.address,
          hash: value.hash,
          maxTime: value.maxTime,
          nothingSent: value.nothingSent === true,
          ...(typeof value.userId === 'string' ? { userId: value.userId } : {}),
          ...(typeof value.confirmedAt === 'number'
            ? { confirmedAt: value.confirmedAt }
            : {}),
          ...(value.shown === true ? { shown: true as const } : {}),
        }
      : null
  } catch {
    return null
  }
}

const noteListeners = new Set<() => void>()

/**
 * Told when this page writes or clears its note, so the balance outside
 * the sheet can say a request is on its way (session storage tells only
 * other pages, and the note is this tab's alone).
 */
export function onSentWithdrawalChange(listener: () => void): () => void {
  noteListeners.add(listener)
  return () => {
    noteListeners.delete(listener)
  }
}

function store(storage: NoteStorage | null, note: SentWithdrawal | null) {
  inPage = note
  if (storage) {
    try {
      if (note) storage.setItem(SENT_WITHDRAWAL_KEY, JSON.stringify(note))
      else storage.removeItem(SENT_WITHDRAWAL_KEY)
    } catch {
      // Quota or a blocked store: the note in this page still holds.
    }
  }
  for (const listener of [...noteListeners]) listener()
}

export function noteSentWithdrawal(
  note: NoteInput,
  storage: NoteStorage | null = sessionNotes()
): void {
  store(storage, {
    kind: note.kind ?? 'withdraw',
    address: note.address,
    hash: note.hash,
    maxTime: note.maxTime,
    nothingSent: note.nothingSent,
    ...(note.userId ? { userId: note.userId } : {}),
  })
}

/** When a note ends (ms): past its time bound and a minute a request can
 * no longer land; a start the network confirmed is held longer, for the
 * balance read (`CONFIRMED_START_MS`). */
export const sentWithdrawalEnds = (note: SentWithdrawal) =>
  note.confirmedAt !== undefined
    ? note.confirmedAt + CONFIRMED_START_MS
    : note.maxTime * 1000 + 60_000

const expired = (note: SentWithdrawal, now: number) =>
  now > sentWithdrawalEnds(note)

/**
 * The note of `kind` for `address`, while its time bound (and a minute)
 * lasts. Reads only: safe during a render. `sentWithdrawal` also forgets an
 * expired one. A note of the other kind is neither read nor forgotten.
 */
export function peekSentWithdrawal(
  address: string | null,
  now: number,
  storage: NoteStorage | null = sessionNotes(),
  kind: NoteKind = 'withdraw'
): SentWithdrawal | null {
  const note = stored(storage) ?? inPage
  if (!note || !address || note.address !== address || note.kind !== kind)
    return null
  return expired(note, now) ? null : note
}

/** As `peekSentWithdrawal`, and an expired note is forgotten. */
export function sentWithdrawal(
  address: string | null,
  now: number,
  storage: NoteStorage | null = sessionNotes(),
  kind: NoteKind = 'withdraw'
): SentWithdrawal | null {
  const note = stored(storage) ?? inPage
  if (!note || !address || note.address !== address || note.kind !== kind)
    return null
  if (expired(note, now)) {
    store(storage, null)
    return null
  }
  return note
}

/**
 * The start of a withdrawal this account sent from this tab, while its note
 * lasts: for the balance outside the sheet, which knows the account and not
 * its wallet. Reads only: safe during a render.
 */
export function peekSentStart(
  userId: string | null,
  now: number,
  storage: NoteStorage | null = sessionNotes()
): SentWithdrawal | null {
  const note = stored(storage) ?? inPage
  if (!note || !userId || note.userId !== userId || note.kind !== 'start')
    return null
  return note.shown || expired(note, now) ? null : note
}

/** Stellar testnet confirmed the start with this hash: the note is held
 * for the balance read from now. Nothing for another hash or a withdrawal. */
export function confirmSentStart(
  hash: string,
  now: number,
  storage: NoteStorage | null = sessionNotes()
): void {
  const note = stored(storage) ?? inPage
  if (note?.hash !== hash || note.kind !== 'start' || note.confirmedAt) return
  store(storage, { ...note, confirmedAt: now })
}

/** The balance read as being withdrawn while this start's note lasted: the
 * note stays for the sheet that follows it, and says nothing more outside. */
export function markSentStartShown(
  hash: string,
  storage: NoteStorage | null = sessionNotes()
): void {
  const note = stored(storage) ?? inPage
  if (note?.hash !== hash || note.kind !== 'start' || note.shown) return
  store(storage, { ...note, shown: true })
}

export function clearSentWithdrawal(
  hash: string,
  storage: NoteStorage | null = sessionNotes()
): void {
  const note = stored(storage) ?? inPage
  if (note?.hash === hash) store(storage, null)
}

/**
 * Sends a signed withdrawal, noted first: the note is written before the
 * request leaves, so a reload while it is sent follows it and never asks
 * the wallet again. The hash is the prepared one (the wallet's signed copy
 * must match it). A send refused before the network took it leaves
 * nothing to follow, so its note is cleared; live, a send that may have
 * reached the network returns its hash rather than throwing.
 */
export async function sendNotedWithdrawal(input: {
  /** A withdrawal unless it says otherwise. */
  kind?: NoteKind
  address: string
  /** The account that sends it (see `SentWithdrawal.userId`). */
  userId?: string | null
  preparedHash: string | null
  maxTime: number
  nothingSent: boolean
  submit: () => Promise<string>
  storage?: NoteStorage | null
}): Promise<string> {
  const storage = input.storage === undefined ? sessionNotes() : input.storage
  const note = (hash: string) =>
    noteSentWithdrawal(
      {
        kind: input.kind ?? 'withdraw',
        address: input.address,
        hash,
        maxTime: input.maxTime,
        nothingSent: input.nothingSent,
        ...(input.userId ? { userId: input.userId } : {}),
      },
      storage
    )
  const noted = input.preparedHash
  if (noted) note(noted)
  let hash: string
  try {
    hash = await input.submit()
  } catch (error) {
    if (noted) clearSentWithdrawal(noted, storage)
    throw error
  }
  if (hash !== noted) {
    if (noted) clearSentWithdrawal(noted, storage)
    note(hash)
  }
  return hash
}

/** How long a read after the network's confirmation may take (what a
 * withdrawal paid): past it, the step goes on without it. */
export const AFTER_CONFIRM_READ_MS = 5_000

/**
 * `read`'s answer, or `fallback` once `ms` pass or when it fails: a read
 * that hangs (an RPC call with no time bound of its own) never holds the
 * step that waits on it.
 */
export function within<T>(
  read: Promise<T>,
  ms: number,
  fallback: T
): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    read.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}
