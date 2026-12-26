/**
 * An emulated wallet and Stellar testnet for the Add money fixture: no
 * network, no keys, no secrets. The address picks the starting state; the
 * test steers the wallet's next answer through `window.__wallet`.
 *
 *   ?linked=no        no wallet linked to the account yet
 *   ?balance=<xlm>    the balance on chain (default 4; 0 with status none)
 *   ?device=<kind>    this device's quick tips (default none)
 *   ?spendable=<xlm>  what the wallet can spend (default 500)
 *   ?price=none       no dollar price
 *   ?paused           Quilltip accepts no tips from balances
 *   ?full             the balance is at its limit
 *   ?connected        a wallet is already connected in the page
 *   ?other-key        another device has quick tips
 *   ?slow             the network takes 25 s to confirm
 *   ?closing          a withdrawal of the balance is under way, unlocked
 *                     (?unlock=later: two days of ledgers ahead; ?unlock=none:
 *                     the index has no unlock ledger)
 *   ?gift=<xlm>       unspent practice money in the balance (default 0)
 *   ?passkey          a first tip with a passkey is available
 *   ?many=<n>         n other devices have quick tips
 *   ?floor=<xlm>      the contract's smallest deposit (default 1, as deployed)
 *   ?ceiling=<xlm>    the contract's largest balance (default 1000, as deployed)
 *   ?price=<usd>      another price for a Lumen on purpose (`none`: no price)
 *   ?stop-fails       Quilltip cannot be told to stop a key (it is behind)
 *   ?stop-silent      Quilltip never answers a stop (the connection is lost)
 *   ?two-here         this browser holds a second, older live approval
 *   ?limit=<xlm>      this device's quick-tips limit (default 50)
 *   ?used=<xlm>       how much of it this device has tipped (default 12)
 *   ?facts=held       what the wallet and the contract allow is not read
 *                     until `window.__chain.answerFacts()`
 *   ?fee=<stroops>    what Stellar testnet asks for a withdrawal, its start
 *                     or its end (`window.__wallet.fee`), stopped when it
 *                     is more than `spendable`, if that is given
 *
 * `window.__wallet.next`: approve (default), slow, decline, close, blocked,
 * wrong-network, wrong-account, offline, fail, locked, poll-fail (sent, then
 * the network reports it failed: nothing is read back), paused (the server
 * refuses the next prepare: Quilltip's payments are switched off),
 * late-read (the wallet takes 1.5 s to sign a link, and the account's
 * read names it 1.5 s after that), unanswered (the wallet never answers a
 * link; the wait ends after 2 s as the live services end it at their limit),
 * answer-held (the wallet signs a link and the proof goes to Quilltip, whose
 * answer waits for `window.__wallet.answerLink()`, the earliest first),
 * fee-high (Stellar testnet asks 7.5 XLM for the next request, above the
 * limit), unreached (it cannot be reached for the next request), signs-other
 * (the wallet approves with another account of its own: nothing is sent).
 *
 * `window.__chain.holdRequest` keeps the next request from being built (a
 * node that does not answer) until `answerRequest()`.
 *
 * `window.__chain` steers the index: `withhold` keeps the next confirmed
 * request out of the balance until `release()`; `revokeSent` lists the next
 * key the network confirms as already turned off; `holdPoll` keeps the next
 * request's confirmation from the network until `release()`; `deviceLate`
 * lists the next key before this device has read it (the device reads as
 * not known yet) until `release()`; `keyLate` applies the next deposit but
 * lists its new key only at `release()` (this device keeps what it had); `answerPoll()` lets held confirmations
 * through and nothing else; `move(stroops, reader)` changes the
 * balance by something that is not this sheet's request (a tip or another
 * deposit, or another reader signing in here); `signedOut(yes)` signs the
 * reader out, in another tab say, and in again; `cancelWithdrawal()` is a
 * deposit from elsewhere that cancels a withdrawal under way;
 * `pollUnanswered` makes the next confirmation fail to arrive (the network
 * could not be reached), and `withdrawnElsewhere()` applies a withdrawal
 * sent before a reload, as the index would. A withdrawal records what the
 * contract paid when it runs (its return value, `withdrawnAmount`):
 * `spendAtSend` spends the reader's own money just before the next one
 * runs (a tip that settles between the review and the signature), and
 * `paidUnread` makes what it paid unreadable. A start of a withdrawal
 * (`withdraw_start`) applies as the index would: the balance is being
 * withdrawn, unlocking 3 days of ledgers ahead; `startedElsewhere()` is
 * one started from another device, and `startedUnseen` is one the balance
 * does not show yet (the contract refuses the next start as it is built,
 * and a request that adds money reads its wait from the network).
 * `startAtPress` starts one between the review and the press, and
 * `waitUnread` makes the next read of the wait fail. `finishedUnseen` is a
 * withdrawal that ended elsewhere while the balance here still shows it (the
 * contract refuses the next one as it is built, and one that was built
 * before fails on the network). `waitsUnanswered` leaves the question
 * whether a withdrawal still waits or an approval is still on, or what
 * became of a request, with no answer; `expireNext` lets the next request to
 * withdraw, to start that, or to turn an approval off, run out of time;
 * `turnedOffElsewhere(keyId)` is an approval that another tab or device
 * turned off on the network, which nothing here has read yet; and `inAlready` is a request that another tab had sent
 * before: refused here, it went through there. `pressUnanswered`
 * leaves the check at the press with no answer once the wallet has
 * approved, and `holdPressCheck` holds that check until
 * `releasePressCheck()`. `log.woken` counts the times Quilltip was asked to
 * read the network soon.
 */
import type { DeviceKind } from '../../../lib/addMoney/plan'
import {
  StepError,
  addsMoney,
  type AddMoneyServices,
  type DepositReceipt,
  type DeviceKey,
  type Operation,
  type PreparedRequest,
  type Reading,
  type StepFailure,
  type WalletConnection,
  type WalletRow,
} from '../../../lib/addMoney/services'
import { useSyncExternalStore } from 'react'
import {
  NOT_UNLOCKED,
  NOT_WAITING_ANY_MORE,
  NO_WITHDRAWAL,
  WITHDRAW_PAUSED,
} from '../../../lib/pocket/balanceWithdraw'
import {
  ALREADY_STARTED,
  startRefusal,
} from '../../../lib/pocket/startWithdrawal'
import { WITHDRAWAL_UNDER_WAY } from '../../../lib/addMoney/words'

const XLM = BigInt(10_000_000)
const DAY = 17_280
export const ADDRESS =
  'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ'
const OTHER = 'GDEFDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSSTUV'
const params = new URLSearchParams(location.search)
const xlm = (value: string | null, fallback: number) =>
  BigInt(Math.round(Number(value ?? fallback) * 1e7)).toString()

type Next =
  | 'approve'
  /** Approves after 3 s, as a reader slow to answer. */
  | 'slow'
  | 'decline'
  | 'close'
  | 'blocked'
  | 'wrong-network'
  | 'wrong-account'
  | 'offline'
  | 'fail'
  | 'locked'
  | 'poll-fail'
  /** Another tab holds the quick tips setup for 2 s more. */
  | 'held'
  /** The server refuses the next prepare: payments are switched off. */
  | 'paused'
  /** The next prepare meets a network fee far above normal (33.5 XLM):
   * refused before the fee row, as the live services refuse it. */
  | 'fee'
  /** The wallet takes 1.5 s to sign a link; the account's read names it
   * 1.5 s after that. */
  | 'late-read'
  /** The wallet never answers a link: after 2 s the wait ends as the live
   * services end it at their time limit, as the reader's choice. */
  | 'unanswered'
  /** The wallet signs a link and the proof is sent; Quilltip's answer
   * waits for `answerLink()`. */
  | 'answer-held'
  /** The next connect stays open (a wallet's window, a code to scan)
   * until `answerConnect()` says how it ends. */
  | 'connect-held'
  /** Stellar testnet asks a fee above the limit for the next request. */
  | 'fee-high'
  /** Stellar testnet cannot be reached for the next request. */
  | 'unreached'
  /** The wallet approves, and another of its accounts signed. */
  | 'signs-other'

type Log = {
  /** Every request the wallet was asked to sign, by kind. */
  signed: string[]
  /** Every transaction sent to the network. */
  sent: string[]
  /** Link proofs that went on to Quilltip: a signature made after the
   * request was stopped is not one. */
  proofs: number
  /** Tips sent (the article's tip button). Add money must never add one. */
  tips: number
  /** Keys stopped in Quilltip (turn off). */
  stopped: number[]
  /** Keys this browser replaced with a newer approval. */
  retired: number[]
  /** Keys this browser's copy was deleted of after a turn off on chain. */
  forgotten: number[]
  /** Times Quilltip was asked to read the network soon (`wake`). */
  woken: number
}

declare global {
  interface Window {
    __wallet: {
      next: Next
      log: Log
      /** What the network asks for taking money out, in stroops; null: its
       * usual fee. The writer's withdrawal (`claim.ts`) reads it too. */
      fee: string | null
      /** What the wallet can spend after its reserve; null: not read. */
      spendable: string | null
      /** Lets Quilltip answer the earliest link whose proof it holds
       * (`answer-held`). */
      answerLink: () => void
      /** Ends the connect that was held (`connect-held`): connected,
       * declined by the reader, or failed. */
      answerConnect: (how: 'connect' | 'decline' | 'fail') => void
    }
    __chain: {
      withhold: boolean
      revokeSent: boolean
      holdPoll: boolean
      deviceLate: boolean
      keyLate: boolean
      /** The next new key is listed, and this device's read keeps what it
       * had (it tips with its earlier approval). */
      keepDevice: boolean
      /** The next new key is listed, and this device's read fails. */
      failRead: boolean
      release: () => void
      answerPoll: () => void
      blinkDevice: (ms: number) => void
      turnOffNewest: () => void
      /** What the tip bar shows, lagging behind (the sheet reads its own
       * balance, so this changes nothing there). */
      tipBalance: (cents: number | null) => void
      move: (stroops: number, reader?: 'same' | 'other') => void
      signedOut: (yes: boolean) => void
      cancelWithdrawal: () => void
      pollUnanswered: boolean
      withdrawnElsewhere: () => void
      spendAtSend: boolean
      paidUnread: boolean
      startedElsewhere: () => void
      /** A withdrawal started elsewhere that the balance does not show
       * yet: the contract refuses a start as it is built. */
      startedUnseen: boolean
      /** A withdrawal ended elsewhere that the balance still shows: the
       * contract refuses the next one as it is built. */
      finishedUnseen: boolean
      /** Whether a withdrawal still waits, or an approval is still on, has
       * no answer (`withdrawalNow`, `approvalNow`): the network is out of
       * reach, or a request can still land. */
      waitsUnanswered: boolean
      /** The next request that takes money out, starts that, or turns an
       * approval off, is not seen in its time bound. */
      expireNext: boolean
      /** Another tab or device turned this approval off on the network. */
      turnedOffElsewhere: (keyId: number) => void
      /** Another tab had sent the very same request (two reviews built
       * within one ledger): a send refused here went through there. */
      inAlready: boolean
      /** A withdrawal starts elsewhere between the review and the press:
       * the check at the press finds it, and nothing is sent. */
      startAtPress: boolean
      /** The next read of the withdrawal's wait fails. */
      waitUnread: boolean
      /** The check at the press has no answer in its time: the approved
       * request is dropped. */
      pressUnanswered: boolean
      /** The check at the press answers only when released. */
      holdPressCheck: boolean
      releasePressCheck: () => void
      /** The next request is not built until `answerRequest()`. */
      holdRequest: boolean
      answerRequest: () => void
      /** What the wallet and the contract allow is read (`?facts=held`). */
      answerFacts: () => void
      /** The account's wallet is linked from another tab or device: the
       * reading names its address from now on. */
      linkedElsewhere: () => void
    }
  }
}
/** Links whose proof Quilltip holds, in the order sent. */
const heldLinks: Array<() => void> = []
/** The connect that is held open, if any. */
let heldConnect: ((how: 'connect' | 'decline' | 'fail') => void) | null = null
window.__wallet = {
  next: 'approve',
  fee: params.get('fee'),
  spendable: params.has('spendable') ? xlm(params.get('spendable'), 0) : null,
  answerLink: () => heldLinks.shift()?.(),
  answerConnect: (how) => {
    heldConnect?.(how)
    heldConnect = null
  },
  log: {
    signed: [],
    sent: [],
    proofs: 0,
    tips: 0,
    stopped: [],
    retired: [],
    forgotten: [],
    woken: 0,
  },
}

/** What a withdrawal costs now, stopped as the live services stop it when
 * the wallet cannot pay it. */
export function withdrawalFee(usual: string): PreparedRequest['fee'] {
  const { fee, spendable } = window.__wallet
  const stroops = fee ?? usual
  if (spendable !== null && BigInt(spendable) < BigInt(stroops))
    throw new StepError({ kind: 'fee-short', feeStroops: stroops, spendable })
  return { stroops, paidBy: 'wallet' }
}

const now = () => Date.now()
const ledger = { sequence: 1_000_000, closedAt: now() }
const balance = xlm(params.get('balance'), params.has('linked') ? 0 : 4)
const gift = xlm(params.get('gift'), 0)
const startKeys: DeviceKey[] = []
const device = (params.get('device') ?? 'none') as DeviceKind
if (device === 'ready' || device === 'expired' || device === 'unchecked')
  startKeys.push({
    keyId: 0,
    publicKey: '11'.repeat(32),
    validUntilLedger:
      device === 'expired'
        ? ledger.sequence + DAY / 2
        : ledger.sequence + 5 * DAY,
    revoked: false,
    spendLimit: xlm(params.get('limit'), 50),
    acceptedTotal: xlm(params.get('used'), 12),
    here: true,
    retired: false,
  })
for (let i = 0; i < Number(params.get('many') ?? 0); i++)
  startKeys.push({
    keyId: 100 + i,
    publicKey: (200 + i).toString(16).padStart(2, '0').repeat(32),
    validUntilLedger: ledger.sequence + 6 * DAY,
    revoked: false,
    spendLimit: (BigInt(50) * XLM).toString(),
    acceptedTotal: '0',
    here: false,
    retired: false,
  })
if (params.has('two-here'))
  // An older approval this browser still holds (its retire did not reach
  // Quilltip).
  startKeys.push({
    keyId: 3,
    publicKey: '33'.repeat(32),
    validUntilLedger: ledger.sequence + 4 * DAY,
    revoked: false,
    spendLimit: (BigInt(20) * XLM).toString(),
    acceptedTotal: '0',
    here: true,
    retired: false,
  })
if (params.has('other-key'))
  startKeys.push({
    keyId: 1,
    publicKey: '22'.repeat(32),
    validUntilLedger: ledger.sequence + 6 * DAY,
    revoked: false,
    spendLimit: (BigInt(50) * XLM).toString(),
    acceptedTotal: (BigInt(3) * XLM).toString(),
    here: false,
    retired: false,
  })

let reading: Reading = {
  userId: 'reader',
  address: params.get('linked') === 'no' ? null : ADDRESS,
  status: params.has('closing')
    ? 'closing'
    : BigInt(balance) > BigInt(0)
      ? 'open'
      : 'none',
  confirmed: balance,
  available: balance,
  priceUsd:
    params.get('price') === 'none'
      ? null
      : Number(params.get('price') ?? 0.1273),
  priceAt: now(),
  accepting: !params.has('paused'),
  keys: startKeys,
  device,
  deviceKeyId: device === 'ready' ? 0 : null,
  ledger,
  // A withdrawal's unlock, as the server indexed it (only while closing,
  // as the live reading), and the practice money in any balance.
  ...(params.has('closing') && {
    withdrawUnlockLedger:
      params.get('unlock') === 'none'
        ? null
        : params.get('unlock') === 'later'
          ? ledger.sequence + 2 * DAY
          : ledger.sequence - 10,
  }),
  ...((params.has('closing') || BigInt(balance) > BigInt(0)) && { gift }),
  passkeyTipAvailable: params.has('passkey'),
  // `device=storage-unavailable&cause=no-lock`: a browser without Web Locks.
  ...(device === 'storage-unavailable'
    ? {
        deviceCause:
          params.get('cause') === 'no-lock'
            ? ('no-lock' as const)
            : ('no-storage' as const),
      }
    : {}),
}
const listeners = new Set<() => void>()
function set(next: Partial<Reading>) {
  reading = { ...reading, ...next }
  listeners.forEach((l) => l())
}
/** What the balance reads with nobody signed in; null: the reader is here. */
let nobody: Reading | null = null
export function readingNow(): Reading {
  return nobody ?? reading
}
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** Deposits the index applied, by transaction (the reader's own only). */
const receipts = new Map<string, DepositReceipt>()
function useReceipt(txHash: string | null): DepositReceipt | null | undefined {
  const r = useSyncExternalStore(subscribe, readingNow)
  if (!txHash) return undefined
  const receipt = receipts.get(txHash) ?? null
  return receipt && receipt.address === r.address ? receipt : null
}
/** A paid withdrawal as the index applies it: the balance less the
 * unspent practice money, which stays in an open balance (none left: no
 * balance), as convex/lib/chain/tabEventHandlers.ts `withdrawn` does. */
function applyWithdraw() {
  const left = BigInt(reading.gift ?? '0')
  set({
    confirmed: left.toString(),
    available: left.toString(),
    status: left > BigInt(0) ? 'open' : 'none',
    withdrawUnlockLedger: undefined,
    gift: left > BigInt(0) ? left.toString() : undefined,
  })
}
/** A started withdrawal as the index applies it (`WithdrawStarted`): the
 * balance is being withdrawn and unlocks 3 days of ledgers ahead. */
function applyStart() {
  set({
    status: 'closing',
    withdrawUnlockLedger: ledger.sequence + 3 * DAY,
    gift: reading.gift ?? '0',
  })
}
/** The contract's refusal of a start, from the balance as it is now
 * (`WithdrawPending`, `NothingToWithdraw`): the rule the live services
 * check before the wallet. */
const startRefused = () =>
  startRefusal({
    status: reading.status,
    tokens: [{ confirmed: reading.confirmed, gift: reading.gift }],
  })
/** The wait the network itself shows: the one the index has read, or one
 * started elsewhere that it has not read yet. Null: none. */
const chainWait = () =>
  reading.status === 'closing'
    ? (reading.withdrawUnlockLedger ?? null)
    : window.__chain.startedUnseen
      ? ledger.sequence + 3 * DAY
      : null
// The check's own words (lib/tab-ui/depositWithdrawal).
const WAIT_CHANGED =
  'A withdrawal of your balance just started, changed or ended. Check your balance before you try again.'
const WAIT_UNREAD =
  'Quilltip couldn’t check for a withdrawal. Check your balance and try again.'
/** What each withdrawal paid when the contract ran it, by hash. */
const paidOnChain = new Map<string, string>()
/** This page's start that the network has, by its hash. */
let startedOnChain: string | null = null
/** The approvals that are off on the network, each by the request that
 * turned it off. Quilltip's own stop is not one. */
const offOnChain = new Map<number, string>()
/** What `Tab.withdraw` pays now: the balance less the unspent practice
 * money, never below zero. */
function paidNow(): string {
  const confirmed = BigInt(reading.confirmed)
  const gift = BigInt(reading.gift ?? '0')
  const paid = confirmed - (gift < confirmed ? gift : confirmed)
  return (paid > BigInt(0) ? paid : BigInt(0)).toString()
}
/** Confirmed requests the index has not applied yet (`withhold`). */
const withheld: Array<() => void> = []
/** Confirmations held back (`holdPoll`). */
const heldPolls: Array<() => void> = []
window.__chain = {
  withhold: false,
  revokeSent: false,
  holdPoll: false,
  deviceLate: false,
  keyLate: false,
  keepDevice: false,
  failRead: false,
  release() {
    window.__chain.withhold = false
    window.__chain.holdPoll = false
    window.__chain.deviceLate = false
    window.__chain.keyLate = false
    window.__chain.keepDevice = false
    window.__chain.failRead = false
    withheld.splice(0).forEach((apply) => apply())
    heldPolls.splice(0).forEach((answer) => answer())
  },
  /** The newest key this browser holds is turned off. */
  turnOffNewest() {
    const here = reading.keys.filter((k) => k.here && !k.revoked)
    const newest = here.reduce<(typeof here)[number] | null>(
      (a, k) => (!a || k.keyId > a.keyId ? k : a),
      null
    )
    if (!newest) return
    set({
      keys: reading.keys.map((k) =>
        k.keyId === newest.keyId ? { ...k, revoked: true } : k
      ),
      ...(reading.deviceKeyId === newest.keyId
        ? { device: 'revoked' as const, deviceKeyId: null }
        : {}),
    })
  },
  // The sheet reads its own balance: what the bar shows changes nothing.
  tipBalance() {
    set({})
  },
  /** This device's read runs again (the index moved): not known for `ms`. */
  blinkDevice(ms) {
    const was = { device: reading.device, deviceKeyId: reading.deviceKeyId }
    set({ device: null, deviceKeyId: null })
    setTimeout(() => set(was), ms)
  },
  answerPoll() {
    window.__chain.holdPoll = false
    heldPolls.splice(0).forEach((answer) => answer())
  },
  cancelWithdrawal() {
    const by = BigInt(10) * XLM
    set({
      status: 'open',
      confirmed: (BigInt(reading.confirmed) + by).toString(),
      available: (BigInt(reading.available) + by).toString(),
      withdrawUnlockLedger: undefined,
    })
  },
  pollUnanswered: false,
  withdrawnElsewhere() {
    paidOnChain.set('tx-withdraw', paidNow())
    applyWithdraw()
  },
  spendAtSend: false,
  paidUnread: false,
  startedElsewhere: applyStart,
  startedUnseen: false,
  finishedUnseen: false,
  waitsUnanswered: false,
  expireNext: false,
  turnedOffElsewhere: (keyId) => void offOnChain.set(keyId, 'another'),
  inAlready: false,
  startAtPress: false,
  waitUnread: false,
  pressUnanswered: false,
  holdPressCheck: false,
  releasePressCheck: () => {},
  holdRequest: false,
  answerRequest: () => {},
  answerFacts: () => {},
  linkedElsewhere: () => set({ address: ADDRESS }),
  signedOut(yes) {
    nobody = yes
      ? {
          ...reading,
          userId: null,
          address: null,
          status: 'none',
          confirmed: '0',
          available: '0',
          keys: [],
        }
      : null
    set({})
  },
  move(stroops, reader = 'same') {
    const by = BigInt(stroops)
    set({
      confirmed: (BigInt(reading.confirmed) + by).toString(),
      available: (BigInt(reading.available) + by).toString(),
      ...(reader === 'other'
        ? { userId: 'another-reader', address: OTHER }
        : {}),
    })
  },
}

/** The fixture's tip, for the article's button: counted, never sent. */
export function recordTip() {
  window.__wallet.log.tips += 1
}

let connection: WalletConnection | null = params.has('connected')
  ? { address: ADDRESS, walletId: 'albedo', walletName: 'Albedo' }
  : null

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

function walletAnswer(walletName: string): StepFailure | null {
  switch (window.__wallet.next) {
    case 'decline':
    case 'close':
      return { kind: 'cancelled' }
    case 'blocked':
      return { kind: 'popup-blocked', wallet: walletName }
    case 'wrong-network':
      return { kind: 'wrong-network', when: 'after', network: null }
    case 'locked':
      return { kind: 'locked', wallet: walletName }
    default:
      return null
  }
}

let nextKey = 2
/** The next poll reports a failure (`poll-fail`). */
let failNextPoll = false
const WALLETS: WalletRow[] = [
  // `?installed`: a wallet in this browser, which signs with the choice.
  ...(params.has('installed')
    ? [
        {
          id: 'freighter',
          name: 'Freighter',
          access: 'installed' as const,
          howToUse: 'Browser extension',
        },
      ]
    : []),
  {
    id: 'xbull',
    name: 'xBull',
    access: 'web',
    howToUse: 'Opens wallet.xbull.app in a new window',
  },
  {
    id: 'albedo',
    name: 'Albedo',
    access: 'web',
    howToUse: 'Opens albedo.link in a new window',
  },
  {
    id: 'varial',
    name: 'Varial',
    access: 'not-installed',
    howToUse: 'Browser extension',
    installUrl: 'https://example.invalid/varial',
  },
]

export const emulatedServices: AddMoneyServices = {
  signer: 'wallet',
  useReading: () => useSyncExternalStore(subscribe, readingNow),
  useDepositReceipt: useReceipt,
  async facts() {
    if (params.get('facts') === 'held')
      await new Promise<void>((answer) => {
        window.__chain.answerFacts = answer
      })
    await pause(150)
    // The deployed testnet contract's limits (config(), read 2026-11-28):
    // min_deposit 1 XLM, max_balance 1000 XLM. `?floor=` sets another floor
    // on purpose (in XLM); `?full` puts the balance at its ceiling.
    const maxBalance = params.has('full')
      ? reading.confirmed
      : xlm(params.get('ceiling'), 1000)
    return {
      spendable: xlm(params.get('spendable'), 500),
      limits: {
        minDeposit: xlm(params.get('floor'), 1),
        maxBalance,
      },
    }
  },
  async wallets() {
    await pause(100)
    return WALLETS
  },
  connection: () => connection,
  async connect(walletId) {
    await pause(300)
    const row = WALLETS.find((w) => w.id === walletId)!
    if (window.__wallet.next === 'connect-held') {
      window.__wallet.next = 'approve'
      const how = await new Promise<'connect' | 'decline' | 'fail'>(
        (answered) => {
          heldConnect = answered
        }
      )
      if (how === 'decline') throw new StepError({ kind: 'cancelled' })
      if (how === 'fail')
        throw new StepError({
          kind: 'wallet-failed',
          message: `${row.name} reported a problem.`,
        })
    }
    const failure = walletAnswer(row.name)
    if (failure) {
      window.__wallet.next = 'approve'
      throw new StepError(failure)
    }
    const address = window.__wallet.next === 'wrong-account' ? OTHER : ADDRESS
    if (window.__wallet.next === 'wrong-account')
      window.__wallet.next = 'approve'
    connection = { address, walletId, walletName: row.name }
    return connection
  },
  async disconnect() {
    connection = null
  },
  async link(stop?: AbortSignal) {
    if (window.__wallet.next === 'unanswered') {
      window.__wallet.next = 'approve'
      await pause(2000)
      throw new StepError({ kind: 'cancelled' })
    }
    // The address is the one asked about. As the live services, a sheet
    // closed during the wait ends its connection and still holds the request.
    const address = connection!.address
    const slow = window.__wallet.next === 'slow'
    if (slow) window.__wallet.next = 'approve'
    await pause(slow ? 3000 : window.__wallet.next === 'late-read' ? 1500 : 300)
    const failure = walletAnswer(connection?.walletName ?? 'Your wallet')
    if (failure) {
      window.__wallet.next = 'approve'
      throw new StepError(failure)
    }
    // The wallet signed. As the live services: a signature that arrives
    // after the reader went back is not sent to Quilltip, so nothing links.
    window.__wallet.log.signed.push('link')
    if (stop?.aborted) throw new StepError({ kind: 'cancelled' })
    window.__wallet.log.proofs += 1
    // Sent: from here the reader's going back stops nothing, as with the
    // live services once the proof has reached Quilltip.
    if (window.__wallet.next === 'answer-held') {
      window.__wallet.next = 'approve'
      await new Promise<void>((answered) => {
        heldLinks.push(answered)
      })
    }
    if (window.__wallet.next === 'late-read') {
      window.__wallet.next = 'approve'
      setTimeout(() => set({ address }), 1500)
    } else set({ address })
    return address
  },
  reader: () => {
    const { userId, address } = readingNow()
    return userId && address ? { userId, address } : null
  },
  async prepare(op: Operation) {
    await pause(200)
    if (window.__chain.holdRequest) {
      window.__chain.holdRequest = false
      await new Promise<void>((answer) => {
        window.__chain.answerRequest = answer
      })
    }
    if (window.__wallet.next === 'fee-high') {
      window.__wallet.next = 'approve'
      throw new StepError({
        kind: 'fee-too-high',
        feeStroops: '75123456',
        ceilingStroops: '10000000',
      })
    }
    if (window.__wallet.next === 'unreached') {
      window.__wallet.next = 'approve'
      throw new StepError({
        kind: 'refused',
        message: 'Quilltip could not reach Stellar testnet.',
        unreached: true,
      })
    }
    if (window.__wallet.next === 'offline') {
      window.__wallet.next = 'approve'
      throw new StepError({ kind: 'offline' })
    }
    if (window.__wallet.next === 'paused') {
      window.__wallet.next = 'approve'
      throw new StepError({ kind: 'refused', message: WITHDRAW_PAUSED })
    }
    if (window.__wallet.next === 'fee') {
      window.__wallet.next = 'approve'
      throw new StepError({
        kind: 'fee-too-high',
        feeStroops: '334912345',
        ceilingStroops: '10000000',
      })
    }
    if (op.kind === 'withdraw-start') {
      // As the live services refuse it, from the server's balance.
      const refused = startRefused()
      if (refused) throw new StepError({ kind: 'refused', message: refused })
      // As the live services say the contract's own refusal of a start.
      if (window.__chain.startedUnseen)
        throw new StepError({
          kind: 'refused',
          message: ALREADY_STARTED,
          retry: false,
        })
      return {
        requestId: `request-start-${nextKey++}`,
        call: 'withdraw_start',
        contractId: 'CB2O'.padEnd(52, 'A') + 'TLFK',
        amount: '0',
        key: null,
        clock: ledger,
        fee: withdrawalFee('143210'),
        maxTime: Math.floor(now() / 1000) + 300,
        payload: {
          kind: 'tx',
          xdr: 'withdraw_start',
          hash: 'tx-withdraw_start',
        },
      } satisfies PreparedRequest
    }
    if (op.kind === 'withdraw') {
      // As the server and the live services refuse it.
      if (reading.status !== 'closing')
        throw new StepError({ kind: 'refused', message: NO_WITHDRAWAL })
      const unlock = reading.withdrawUnlockLedger ?? null
      if (unlock === null || ledger.sequence < unlock)
        throw new StepError({ kind: 'refused', message: NOT_UNLOCKED })
      // As the live services say the contract's own refusal.
      if (window.__chain.finishedUnseen)
        throw new StepError({
          kind: 'refused',
          message: NOT_WAITING_ANY_MORE,
          retry: false,
          otherRequest: true,
        })
      return {
        requestId: `request-withdraw-${nextKey++}`,
        call: 'withdraw',
        contractId: 'CB2O'.padEnd(52, 'A') + 'TLFK',
        amount: '0',
        key: null,
        clock: ledger,
        fee: withdrawalFee('187654'),
        maxTime: Math.floor(now() / 1000) + 300,
        // The hash it is sent under, as live (the signed copy matches it).
        payload: { kind: 'tx', xdr: 'withdraw', hash: 'tx-withdraw' },
      } satisfies PreparedRequest
    }
    const key =
      op.kind === 'turn-off' || (op.kind === 'add' && !op.withQuickTips)
        ? null
        : {
            publicKey: (nextKey++).toString(16).padStart(2, '0').repeat(32),
            validUntil: ledger.sequence + 7 * DAY,
            spendLimit: (() => {
              const after = BigInt(
                op.kind === 'add' ? op.balanceAfter : op.balance
              )
              // $50 at today's price, as the live key plan sets it.
              const cap = BigInt(Math.floor((5000 * 1e7) / (0.1273 * 100)))
              return (after > BigInt(0) && after < cap ? after : cap).toString()
            })(),
          }
    const kind =
      op.kind === 'add'
        ? op.withQuickTips
          ? 'open_session'
          : 'deposit'
        : op.kind === 'quick-tips'
          ? 'register_key'
          : `revoke_key:${op.keyId}`
    // As the live services read the wait for a request that adds money.
    const adds = op.kind === 'add' && BigInt(op.amount) > BigInt(0)
    if (adds && window.__chain.waitUnread) {
      window.__chain.waitUnread = false
      throw new StepError({
        kind: 'withdrawal-check',
        reason: 'unavailable',
        message: WAIT_UNREAD,
      })
    }
    return {
      ...(adds && {
        funding: {
          simulationLedger: ledger.sequence,
          unlockLedger: chainWait(),
        },
      }),
      requestId: `request-${nextKey}`,
      call: kind.split(':')[0] as PreparedRequest['call'],
      contractId: 'CB2O'.padEnd(52, 'A') + 'TLFK',
      amount: op.kind === 'add' ? op.amount : '0',
      key,
      clock: ledger,
      // A first deposit with a key, as measured on Stellar testnet.
      fee: {
        stroops: op.kind === 'add' ? '953987' : '214213',
        paidBy: 'wallet',
      },
      maxTime: Math.floor(now() / 1000) + 300,
      payload: { kind: 'tx', xdr: kind, hash: `tx-${kind}` },
    } satisfies PreparedRequest
  },
  async warm() {},
  async approve(prepared, _address, consent) {
    // As live: only for the wait the review showed, none or the one the
    // pressed button said it cancels; the wallet is not asked otherwise.
    const funds = addsMoney(prepared)
    const agreed =
      prepared.funding && consent?.cancelsWithdrawal
        ? prepared.funding.unlockLedger
        : null
    if (
      funds &&
      (!prepared.funding || prepared.funding.unlockLedger !== agreed)
    )
      throw new StepError({
        kind: 'withdrawal-check',
        reason: 'changed',
        message: WITHDRAWAL_UNDER_WAY,
      })
    await pause(window.__wallet.next === 'slow' ? 3000 : 400)
    const failure = walletAnswer(connection?.walletName ?? 'Your wallet')
    if (failure) {
      window.__wallet.next = 'approve'
      throw new StepError(failure)
    }
    if (window.__wallet.next === 'held') {
      window.__wallet.next = 'approve'
      throw new StepError({ kind: 'held-elsewhere', until: Date.now() + 2_000 })
    }
    if (window.__wallet.next === 'wrong-account') {
      window.__wallet.next = 'approve'
      throw new StepError({
        kind: 'wrong-account',
        expected: ADDRESS,
        actual: OTHER,
      })
    }
    const xdr = prepared.payload.kind === 'tx' ? prepared.payload.xdr : ''
    window.__wallet.log.signed.push(xdr)
    if (window.__wallet.next === 'signs-other') {
      window.__wallet.next = 'approve'
      throw new StepError({
        kind: 'wrong-account',
        expected: ADDRESS,
        actual: null,
      })
    }
    // The read at the press ran while the wallet was open: a wait that is
    // not the one agreed to ends the request here, signed and never sent.
    if (funds && window.__chain.startAtPress) {
      window.__chain.startAtPress = false
      window.__chain.startedUnseen = true
    }
    if (funds && window.__chain.holdPressCheck) {
      window.__chain.holdPressCheck = false
      await new Promise<void>((released) => {
        window.__chain.releasePressCheck = released
      })
    }
    if (funds && window.__chain.pressUnanswered) {
      window.__chain.pressUnanswered = false
      throw new StepError({
        kind: 'withdrawal-check',
        reason: 'unavailable',
        message: WAIT_UNREAD,
        approved: true,
      })
    }
    // The wallet approved, and the request is dropped: said as that.
    if (funds && chainWait() !== agreed)
      throw new StepError({
        kind: 'withdrawal-check',
        reason: 'changed',
        message: WAIT_CHANGED,
        approved: true,
      })
    return { requestId: prepared.requestId, kind: 'tx', signedXdr: xdr }
  },
  wake() {
    window.__wallet.log.woken += 1
  },
  async submit(signed, prepared) {
    const xdr = prepared.payload.kind === 'tx' ? prepared.payload.xdr : ''
    startedOnChain = null
    if (window.__wallet.next === 'fail') {
      window.__wallet.next = 'approve'
      if (window.__chain.inAlready)
        await emulatedServices.submit(signed, prepared)
      throw new StepError({ kind: 'failed' })
    }
    window.__wallet.log.sent.push(signed.kind === 'tx' ? signed.signedXdr : '')
    if (window.__wallet.next === 'poll-fail') {
      // Sent, then refused by the network: nothing is ever read back.
      window.__wallet.next = 'approve'
      failNextPoll = true
      return `tx-${xdr}`
    }
    // A key made on a device with no working key reads as pending until the
    // server lists it, as the live device read does.
    // (A device not checked against the ledger stays unchecked.)
    if (
      prepared.key &&
      reading.device !== 'ready' &&
      reading.device !== 'unchecked'
    )
      set({ device: 'pending', deviceKeyId: null })
    // The indexer reads it back a moment later (or much later with ?slow),
    // unless the test withholds it.
    const hash = `tx-${xdr}`
    if (xdr === 'withdraw_start') {
      // The contract refuses it once a withdrawal is under way or nothing
      // of the reader's own is left: sent, then failed, nothing changes.
      if (startRefused()) {
        failNextPoll = true
        return hash
      }
      // The network never takes it, and nothing starts.
      if (window.__chain.expireNext) return hash
      startedOnChain = hash
      setTimeout(
        () =>
          window.__chain.withhold ? withheld.push(applyStart) : applyStart(),
        params.has('slow') ? 25_000 : 600
      )
      return hash
    }
    if (xdr === 'withdraw') {
      // The contract refuses it once nothing is pending (a deposit
      // cancelled it, or another tab finished it): sent, then failed, and
      // nothing moves.
      if (reading.status !== 'closing' || window.__chain.finishedUnseen) {
        failNextPoll = true
        return hash
      }
      // The network never takes it, and nothing moves.
      if (window.__chain.expireNext) return hash
      if (window.__chain.spendAtSend) {
        // A tip accepted earlier settles first and spends the own money.
        window.__chain.spendAtSend = false
        const gift = BigInt(reading.gift ?? '0')
        const confirmed = BigInt(reading.confirmed)
        const left = confirmed < gift ? confirmed : gift
        set({ confirmed: left.toString(), available: left.toString() })
      }
      paidOnChain.set(hash, paidNow())
      setTimeout(
        () =>
          window.__chain.withhold
            ? withheld.push(applyWithdraw)
            : applyWithdraw(),
        params.has('slow') ? 25_000 : 600
      )
      return hash
    }
    if (xdr.startsWith('revoke_key')) {
      // The network never takes it, and the approval stays on.
      if (window.__chain.expireNext) return hash
      offOnChain.set(Number(xdr.split(':')[1]), hash)
    }
    const apply = () => {
      const amount = BigInt(prepared.amount)
      const confirmed = (BigInt(reading.confirmed) + amount).toString()
      const available = (BigInt(reading.available) + amount).toString()
      let keys = reading.keys
      let next: Partial<Reading> = {}
      if (xdr.startsWith('revoke_key')) {
        const id = Number(xdr.split(':')[1])
        keys = keys.map((k) =>
          k.keyId === id
            ? { ...k, revoked: true, validUntilLedger: ledger.sequence }
            : k
        )
        if (id === reading.deviceKeyId)
          next = { device: 'revoked', deviceKeyId: null }
      } else if (prepared.key) {
        const keyId = keys.length + 10
        const revoked = window.__chain.revokeSent
        window.__chain.revokeSent = false
        keys = [
          ...keys,
          {
            keyId,
            publicKey: prepared.key.publicKey,
            validUntilLedger: prepared.key.validUntil,
            revoked,
            spendLimit: prepared.key.spendLimit,
            acceptedTotal: '0',
            here: true,
            retired: false,
          },
        ]
        next = revoked
          ? { device: 'revoked', deviceKeyId: null }
          : { device: 'ready', deviceKeyId: keyId }
      }
      if (amount > BigInt(0) && reading.address)
        receipts.set(hash, {
          txHash: hash,
          address: reading.address,
          amount: prepared.amount,
        })
      // A device that has not read the new key yet reads as not known,
      // as the live reading does while the keys changed under it.
      const late = window.__chain.deviceLate && !!prepared.key
      const keyLate = window.__chain.keyLate && !!prepared.key
      set({
        confirmed,
        available,
        keys: keyLate ? reading.keys : keys,
        // A deposit cancels a withdrawal under way (the contract).
        status: BigInt(confirmed) > BigInt(0) ? 'open' : reading.status,
        ...(keyLate || (window.__chain.keepDevice && !!prepared.key)
          ? {}
          : window.__chain.failRead && !!prepared.key
            ? { device: 'storage-unavailable' as const, deviceKeyId: null }
            : late
              ? { device: null, deviceKeyId: null }
              : next),
      })
      if (late) withheld.push(() => set(next))
      if (keyLate) withheld.push(() => set({ keys, ...next }))
      // The balance and the keys are two reads: the second lands a
      // moment after the first, as the live queries do.
      setTimeout(() => set({}), 80)
    }
    setTimeout(
      () => (window.__chain.withhold ? withheld.push(apply) : apply()),
      params.has('slow') ? 25_000 : 600
    )
    return hash
  },
  async poll() {
    await pause(params.has('slow') ? 26_000 : 500)
    if (window.__chain.holdPoll)
      await new Promise<void>((done) => heldPolls.push(done))
    if (window.__chain.pollUnanswered) {
      window.__chain.pollUnanswered = false
      throw new Error('the network could not be reached')
    }
    if (failNextPoll) {
      failNextPoll = false
      return 'FAILED'
    }
    if (window.__chain.expireNext) {
      window.__chain.expireNext = false
      return 'TIMEOUT'
    }
    return 'SUCCESS'
  },
  async withdrawnAmount(hash) {
    return window.__chain.paidUnread ? null : (paidOnChain.get(hash) ?? null)
  },
  async withdrawalNow(_address, sent) {
    await pause(150)
    if (window.__chain.waitsUnanswered) return null
    if (sent && paidOnChain.has(sent.hash)) return 'paid'
    return reading.status === 'closing' && !window.__chain.finishedUnseen
      ? 'waiting'
      : 'none'
  },
  async withdrawalAfterStart(_address, sent) {
    await pause(150)
    if (window.__chain.waitsUnanswered) return null
    if (sent && (window.__chain.inAlready || sent.hash === startedOnChain))
      return 'paid'
    return reading.status === 'closing' || window.__chain.startedUnseen
      ? 'waiting'
      : 'none'
  },
  async approvalNow(_address, keyId, sent) {
    await pause(150)
    if (window.__chain.waitsUnanswered) return null
    const by = offOnChain.get(keyId)
    if (sent && (window.__chain.inAlready || by === sent.hash)) return 'paid'
    return by === undefined ? 'on' : 'ended'
  },
  async requestNow() {
    await pause(150)
    if (window.__chain.waitsUnanswered) return null
    return window.__chain.inAlready ? 'paid' : 'over'
  },
  drop() {},
  async retireAfterBind() {
    // Live, the older keys retire once the new one is bound here; while
    // this device still tips with its earlier approval, none does yet.
    if (window.__chain.keepDevice) return
    // The newest key this browser holds is kept; the older ones retire.
    const here = reading.keys.filter((k) => k.here && !k.revoked)
    const newest = here.reduce<DeviceKey | null>(
      (a, k) => (!a || k.keyId > a.keyId ? k : a),
      null
    )
    const older = here.filter((k) => k !== newest)
    window.__wallet.log.retired.push(...older.map((k) => k.keyId))
    set({
      keys: reading.keys.map((k) =>
        older.includes(k)
          ? { ...k, revoked: true, retired: true, here: false }
          : k
      ),
    })
  },
  async forgetKey(keyId) {
    window.__wallet.log.forgotten.push(keyId)
  },
  async stopKey(keyId) {
    await pause(150)
    if (params.has('stop-silent')) return new Promise(() => {})
    if (params.has('stop-fails'))
      throw new StepError({
        kind: 'refused',
        message:
          'Quilltip is catching up with Stellar testnet. Try again in a minute.',
      })
    window.__wallet.log.stopped.push(keyId)
    const keys = reading.keys.map((k) =>
      k.keyId === keyId ? { ...k, revoked: true } : k
    )
    set({
      keys,
      ...(keyId === reading.deviceKeyId
        ? { device: 'revoked' as const, deviceKeyId: null }
        : {}),
    })
  },
  now,
}
