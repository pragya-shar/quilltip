/**
 * What the Add money, quick tips and turn off sheets need from the world:
 * the reader's balance and device, Stellar testnet, the wallet. One seam,
 * so the app passes the live services (`./live/services`, loaded with the
 * sheet) and a fixture passes an emulated wallet and chain. Types only.
 *
 * Where the money comes from is the wallet steps only (`wallets`,
 * `connect`, `link`, `sign`): the amount, the review with its consent
 * line, the Added state and the return to the line read `Reading` and
 * `PreparedRequest` and do not know the source. A second source (an
 * account that needs no wallet) adds its own approve step beside `sign`.
 */
import type {
  LedgerClock,
  PreparedBalanceCall,
  SignedBalanceCall,
} from '@/lib/balance/signer'
import type { Sender } from './devices'
import type { DeviceKind } from './plan'

/**
 * The balance call shapes are shared with the passkey account
 * (`BalanceSigner`): only `payload` and who pays the fee differ.
 */
export type { LedgerClock, PreparedBalanceCall, SignedBalanceCall }

/** One quick-tips approval on the balance, as the server lists it. */
export type DeviceKey = {
  keyId: number
  publicKey: string | null
  validUntilLedger: number
  revoked: boolean
  /** Stroops; null when the server does not return it. */
  spendLimit: string | null
  /** Stroops accepted under this key so far; null when not returned. */
  acceptedTotal: string | null
  /** This browser holds the key. */
  here: boolean
  /** This browser replaced it with a newer approval and deleted it. */
  retired: boolean
}

export type DeviceCause = 'no-lock' | 'no-storage'

/** The reader's money as the sheets read it, reactive. */
export type Reading = {
  /** Null while signed out. */
  userId: string | null
  /** The wallet address linked to the account on this network, or null. */
  address: string | null
  /** `none`: no balance yet. `closing`: a withdrawal is under way. */
  status: 'none' | 'open' | 'closing'
  /** The balance on chain, in stroops. */
  confirmed: string
  /** What tips can still use: the balance less accepted tips not yet
   * paid, in stroops. */
  available: string
  /** One XLM in dollars, or null when no price is known. */
  priceUsd: number | null
  /** When the price was read (ms), or null. */
  priceAt: number | null
  /** Quilltip accepts tips from balances (deposits pause otherwise). */
  accepting: boolean
  keys: DeviceKey[]
  /** This device's quick tips, or null while it is read. */
  device: DeviceKind | null
  /** Why this browser keeps no key, with `device` `storage-unavailable`:
   * no locks across pages, or no storage. */
  deviceCause?: DeviceCause
  /** The key this device tips with, when it can. */
  deviceKeyId: number | null
  /** The indexer's latest ledger, for dates; null when unknown. */
  ledger: LedgerClock | null
  /** Only while `closing`: the ledger at which the withdrawal unlocks, as
   * the server indexed it; null when the index has none. */
  withdrawUnlockLedger?: number | null
  /** While there is a balance: the unspent practice money in `confirmed`,
   * in stroops. `Tab.withdraw` pays `confirmed` less this; it stays. */
  gift?: string
  /** A first tip with a passkey (no wallet) can go through now: the one
   * public answer the newcomer sheet reads too. */
  passkeyTipAvailable?: boolean
}

/** The reader's own deposit, once the index applied it to their balance
 * (`balance.depositReceipt`). */
export type DepositReceipt = {
  txHash: string
  /** The wallet it came from: the reader's verified address. */
  address: string
  /** Stroops. */
  amount: string
}

export type WalletRow = {
  id: string
  name: string
  /** How it opens: an extension here, a web wallet, a phone app. */
  access: 'installed' | 'web' | 'mobile' | 'not-installed' | 'unavailable'
  /** The second line ("Opens albedo.link in a new window"). */
  howToUse: string
  icon?: string
  installUrl?: string
  unavailableReason?: string
}

export type WalletConnection = {
  address: string
  walletId: string
  walletName: string
}

/**
 * The name the sheets use. A call that adds money (a deposit, or opening
 * with an amount) also says what the network showed of a withdrawal when
 * its envelope was built: adding money cancels a withdrawal's wait, so the
 * review shows it and the approval is checked against it.
 */
export type PreparedRequest = PreparedBalanceCall & {
  funding?: {
    /** The ledger the envelope was simulated at. */
    simulationLedger: number
    /** The wait's unlock ledger as read at or after that ledger; null:
     * no withdrawal is under way. */
    unlockLedger: number | null
  }
}

/** Whether the call adds money to the balance, which cancels a wait. */
export const addsMoney = (prepared: PreparedBalanceCall) =>
  prepared.call === 'deposit' ||
  (prepared.call === 'open_session' && BigInt(prepared.amount) > BigInt(0))

/** What the reader asked for. */
export type Operation =
  | {
      kind: 'add'
      amount: string
      withQuickTips: boolean
      balanceAfter: string
      /** Today's price: the approval's cap is set in dollars ($50). */
      priceUsd: number | null
    }
  | { kind: 'quick-tips'; balance: string; priceUsd: number | null }
  | { kind: 'turn-off'; keyId: number }
  /** The reader's whole balance, less unspent practice money, to their
   * wallet once the withdrawal has unlocked (`Tab.withdraw`). */
  | { kind: 'withdraw' }
  /** The start of that withdrawal from an open balance
   * (`Tab.withdraw_start`): the balance unlocks 3 days later. */
  | { kind: 'withdraw-start' }

/**
 * Why a step stopped. `cancelled`: the reader's choice (declined, closed the
 * window, Cancel, no answer in time). Every other kind is not a choice.
 */
export type StepFailure =
  | { kind: 'cancelled' }
  | { kind: 'popup-blocked'; wallet: string }
  | { kind: 'locked'; wallet: string }
  | { kind: 'wrong-network'; when: 'before' | 'after'; network: string | null }
  | { kind: 'unsupported'; wallet: string }
  /** `actual`: the account the wallet is on, found before it was asked to
   * sign; null when another account signed (the wallet has answered).
   * `expected` is empty while a wallet is being linked. */
  | { kind: 'wrong-account'; expected: string; actual: string | null }
  | { kind: 'fee-too-high'; feeStroops: string; ceilingStroops: string }
  /** A withdrawal's network fee is more than the wallet can spend after
   * its reserve: stopped before the wallet is asked. */
  | { kind: 'fee-short'; feeStroops: string; spendable: string }
  /** The network has no account for the wallet's address, so it can pay no
   * fee; and the fee the network answered is not a number. */
  | { kind: 'no-account' }
  | { kind: 'fee-unread' }
  /** The prepared call is not one this browser can approve. */
  | { kind: 'not-ours' }
  | { kind: 'envelope-changed' }
  | { kind: 'offline' }
  /** The check for a withdrawal that adding money would cancel stopped the
   * request, and nothing was sent: the wait is not the one the reader
   * agreed to (`changed`), or it could not be read (`unavailable`). */
  | {
      kind: 'withdrawal-check'
      reason: 'changed' | 'unavailable'
      message: string
      /** The wallet had approved the request when the check stopped it.
       * The signed request was dropped: Quilltip keeps no copy of it. */
      approved?: true
    }
  /** The server or the network refused before anything was signed. */
  | {
      kind: 'refused'
      message: string
      /** false: trying again cannot help; the sheet offers no Try again. */
      retry?: false
      /** Another request of the reader's may still go through and add
       * money, or has gone through: the ending then speaks of this one
       * only. */
      otherRequest?: true
      /** No answer came: nobody refused it. */
      unreached?: true
    }
  /** This browser could not make or keep a quick-tips key before anything
   * was prepared or sent: `engine` (no protected-key support), `no-storage`
   * (the key store refused to read or write), or `failed` (key-making failed
   * transiently and may work on a later try). */
  | { kind: 'no-key'; cause: 'engine' | 'no-storage' | 'failed' }
  /** Another tab holds the reader's quick tips setup until `until` (device
   * ms); Try again opens after it. */
  | { kind: 'held-elsewhere'; until: number }
  /** Sent, and the network reported a failure. */
  | { kind: 'failed' }
  /** Sent, and not confirmed within the request's time bound. */
  | { kind: 'expired' }
  | { kind: 'wallet-failed'; message: string }

export class StepError extends Error {
  readonly failure: StepFailure
  constructor(failure: StepFailure) {
    super(failure.kind)
    this.name = 'StepError'
    this.failure = failure
  }
}

export type ChainFacts = {
  /** What the linked wallet can spend after its reserve; null if unknown. */
  spendable: string | null
  limits: { minDeposit: string; maxBalance: string } | null
}

/** A request the wallet approved, as the network knows it. */
export type SentRequest = {
  hash: string
  /** Unix seconds: no ledger that closes later takes it. */
  maxTime: number
}

/** Whether a withdrawal of the reader's balance waits; or the request asked
 * about went through; or it is not known yet. */
export type WithdrawalNow = 'waiting' | 'none' | 'paid' | null

export type AddMoneyServices = {
  /** Who approves: the reader's wallet, or a passkey account. */
  signer: 'wallet' | 'passkey'
  /** The reader's money, reactive; undefined while loading. */
  useReading(): Reading | undefined
  /** Who is signed in now, with the wallet linked to the account, read at
   * the call and not from the last render. Null with nobody signed in, with
   * no wallet linked, and while it is not known. */
  reader(): Sender | null
  /**
   * This reader's deposit made by `txHash`, reactive: null until the index
   * has applied it to the signed-in reader's balance (never for another
   * reader's), undefined while loading or with no hash.
   */
  useDepositReceipt(txHash: string | null): DepositReceipt | null | undefined
  /** The wallet's spendable funds and the contract's deposit limits. */
  facts(address: string): Promise<ChainFacts>
  /** The wallets this browser can use, in the picker's order. */
  wallets(): Promise<WalletRow[]>
  /** The wallet connected in this page, without a prompt. */
  connection(): WalletConnection | null
  /** Connects a wallet; throws `StepError`. */
  connect(walletId: string): Promise<WalletConnection>
  /** Ends a connection this sheet made. */
  disconnect(): Promise<void>
  /** Proves the connected wallet is the reader's and links it (a message,
   * or a transaction that is never sent). Throws `StepError`. Once `stop`
   * is aborted (the reader went back), no further request goes to the
   * wallet or to Quilltip, and a signature that arrives is never sent to
   * Quilltip: nothing is linked, and it ends as `cancelled`. A request the
   * wallet already holds is not withdrawn: the wallet may still show it.
   * A proof that had reached Quilltip before the abort does link. */
  link(stop?: AbortSignal): Promise<string>
  /** Builds and simulates the request with the linked address as source:
   * no wallet is asked. Throws `StepError`. */
  prepare(op: Operation, address: string): Promise<PreparedRequest>
  /**
   * Loads what the approval needs (the wallet kit, the envelope checks)
   * while the review is read, so the press reaches the wallet with no
   * network wait: a wallet window must open inside the reader's tap, or
   * Safari blocks it.
   */
  warm(): Promise<void>
  /**
   * The approval (`BalanceSigner.approve`): asks the wallet to sign exactly
   * `prepared`, then checks the signed envelope is the one shown. Called
   * from the tap. Throws `StepError`.
   *
   * `consent.cancelsWithdrawal`: the reader pressed the button that says
   * adding this money cancels the withdrawal the review showed. Without
   * it, a call that adds money is refused while a wait is under way.
   *
   * `still`: whether the request is still for whoever is signed in. Asked
   * after everything the approval waits for, directly before the wallet:
   * if not, no wallet is asked and it throws `ReaderChanged`.
   */
  approve(
    prepared: PreparedRequest,
    address: string,
    consent?: { cancelsWithdrawal: boolean },
    still?: () => boolean
  ): Promise<SignedBalanceCall>
  /** Sends a signed call; resolves its transaction hash. Throws
   * `StepError`. `still` is asked directly before the first send: if not,
   * nothing is sent and it throws `ReaderChanged`. */
  submit(
    signed: SignedBalanceCall,
    prepared: PreparedBalanceCall,
    still?: () => boolean
  ): Promise<string>
  /**
   * Tells Quilltip that Stellar testnet confirmed a wallet's deposit or
   * start of a withdrawal, so the balance is read sooner. Best effort: it
   * waits for nothing, changes no outcome and reports no error. Absent
   * where nothing can be told.
   */
  wake?(): void
  /** Polls until the network has a result or the time bound passes. */
  poll(
    hash: string,
    maxTime: number,
    signal: AbortSignal
  ): Promise<'SUCCESS' | 'FAILED' | 'TIMEOUT'>
  /**
   * What a confirmed `withdraw` paid to the wallet, in stroops, read from
   * the transaction's own return value (the contract returns the amount
   * it paid). Null when it cannot be read. Reads only; never throws.
   */
  withdrawnAmount?(hash: string): Promise<string | null>
  /**
   * What the network shows now of the withdrawal of this reader's balance,
   * after a withdraw request. A request that was refused, timed out or was
   * never sent cannot say it: another tab or device can have finished the
   * withdrawal. `sent`: that request, when it was sent. "Paid": by that
   * very request. "Waiting" then comes only once the network has refused
   * that request, or can no longer take it, so it is not said of money that
   * is about to move. Null: not known yet. Reads only; never throws.
   */
  withdrawalNow(address: string, sent?: SentRequest): Promise<WithdrawalNow>
  /**
   * The same after a request to start a withdrawal. "Paid": that very
   * request started it. "None" then comes only once that request can no
   * longer land.
   */
  withdrawalAfterStart(
    address: string,
    sent?: SentRequest
  ): Promise<WithdrawalNow>
  /**
   * The same of one approval, after a request to turn it off. "Paid": that
   * very request turned it off. "Ended": the approval is off on the network,
   * by whichever request, or by its date. "On" then comes only once that
   * request can no longer land.
   */
  approvalNow(
    address: string,
    keyId: number,
    sent?: SentRequest
  ): Promise<'paid' | 'ended' | 'on' | null>
  /**
   * What became of a sent request itself. One that the network refused can
   * have gone through all the same, sent by another tab: two reviews built
   * within one ledger are the same transaction. "Over": it did not go
   * through, and no longer can. Null: not known yet. Reads only; never
   * throws.
   */
  requestNow(sent: SentRequest): Promise<'paid' | 'over' | null>
  /** Quilltip stops accepting tips under the key at once, before the
   * wallet confirms it on the network; this browser deletes the key if it
   * holds it. Throws `StepError`. */
  stopKey(keyId: number, address: string): Promise<void>
  /**
   * Once a key this browser sent is bound: this browser's older keys are
   * stopped in Quilltip and deleted here, the newest sent key kept, so one
   * browser never holds two live approvals. No wallet step. Best effort;
   * never throws.
   */
  retireAfterBind(address: string): Promise<void>
  /**
   * The flow will not send this approved request (the reader left while
   * the wallet was open): whatever was reserved for it is let go.
   */
  drop(signed: SignedBalanceCall): void
  /** Deletes this browser's copy of a key the network has turned off. */
  forgetKey(keyId: number, address: string): Promise<void>
  /** Client time, ms. */
  now(): number
}
