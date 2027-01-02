/**
 * View models for the balance, tip, activity and earnings screens. Plain
 * data: the UI
 * reads these from the hooks in `hooks/payments/` and never imports Convex,
 * the wallet kit or `lib/stellar` directly. Type-only imports, so this file
 * adds nothing to a bundle.
 */
import type { MoneyMoves } from '@/lib/pocket/moves'
import type { RefillAsk } from '@/lib/pocket/practiceRefill'
import type { Id } from '@/convex/_generated/dataModel'
import type { BackupClosedState } from '@/lib/passkey/backupAnswers'
import type { PreparedTabTip } from '@/lib/stellar/v2/tab/voucher'
import type { OtherTips } from './crossedPress'
import type { AmountAsset } from '@/lib/tokens/exact'

/** Integer US cents (running figures may carry 1/10,000 of a cent). */
export type Cents = number

/**
 * An amount in dollars and its display text ("$4.20", exact; `formatMoney`).
 * `converted`: converted from a token amount at today's price (the reader's
 * spendable); false or absent for a figure stored at tip time. Its display
 * follows `CONVERTED_STYLE` in `money.ts`; write it yourself with
 * `formatMoney(cents, { converted, convertedStyle })` to choose otherwise.
 */
export type Money = {
  cents: Cents
  display: string
  converted?: boolean
  /** For a screen reader: "about 18 dollars 40" (`spokenMoney`). */
  spoken?: string
  /** On a tip amount (the amounts offered and the one chosen): the short
   * text for a control, "$1", "$0.50" (`tipAmount`). Rows and receipts use
   * `display`. */
  short?: string
}

export type PassageRef = {
  text: string
  startOffset: number
  endOffset: number
  startContainerPath?: string
  endContainerPath?: string
}

/**
 * A first tip's request, as its gift ask sent it (`practice.grantFirst`
 * with `tip`): the request id, the tip's fields, and the prepare the
 * server made with the granted key, when it made one. A send uses the id
 * and the prepare only for exactly these fields, and a prepare that may be
 * too old to submit (`madeAt`) is made again before anything is signed; any
 * other tip gets a new id and prepares as usual.
 */
/** Two clock readings at one moment (`FirstTipRequest.madeAt`). `steady` is
 * null for a request another page of this browser made. */
export type RequestClocks = { steady: number | null; wall: number }

export type FirstTipRequest = {
  requestId: string
  articleId: string
  amountCents: number
  highlight: PassageRef | null
  /**
   * When the run made the request, before any ask left with it, so
   * earlier than any prepare the server makes for it: the page's steady
   * clock (`performance.now()`) and the wall clock (`Date.now()`). The
   * steady clock can stop while the device sleeps, and the wall clock can
   * be set back, so the request's age is the larger of the two. Never
   * sent.
   */
  madeAt: RequestClocks
  /** The press that asked (lib/payments/pressRule.ts): its id, the presses
   * whose tip it may take over, and the first press of the tip that it goes
   * on with. As private as the request id. */
  press?: { id: string; names: readonly string[]; first?: string }
  /** The other id of the same tip, which went with this one. */
  replaces?: string
  prepared?: FirstPrepared
}

/** A prepare that a gift ask brought. `receivedAt`: both clocks as it came. */
export type FirstPrepared = PreparedTabTip &
  OtherTips & { receivedAt?: RequestClocks }

/** From a string id: `tipTargetOf` in `target.ts`, which checks it. */
export type TipTarget =
  | { kind: 'article'; articleId: Id<'articles'> }
  | { kind: 'passage'; articleId: Id<'articles'>; passage: PassageRef }

/** Settlement of one balance tip (no direct payout yet). */
export type SettlementState = 'accepted' | 'on-chain' | 'not-paid'

/**
 * Why a tip was not paid. `shortfall`: the reader's balance was short when
 * it was paid out; it goes through if the reader adds money. The others are
 * final: the reader keeps the money.
 */
export type NotPaidReason = 'shortfall' | 'expired' | 'rejected' | 'reset'

/** Why this reader cannot tip from the balance here and now. */
/** This device's quick-tip state in detail (`DeviceKeyView['kind']`). */
export type DeviceKind =
  | 'ready'
  | 'pending'
  | 'none'
  | 'other-device'
  | 'gone'
  | 'expired'
  | 'revoked'
  | 'stopped'
  | 'storage-unavailable'
  | 'unchecked'
  /** This browser cannot make or keep a protected key and holds no usable
   * key (`withKeyProtection`, lib/tab-ui/key-plan.ts). */
  | 'unprotected'

export type UnavailableReason =
  | 'signed-out'
  | 'no-balance'
  | 'closing'
  | 'device'
  /** This device holds an approval that cannot be checked yet (no ledger
   * read): tipping waits, and nothing asks for a new approval. */
  | 'device-checking'
  | 'own-article'
  | 'not-tippable'
  | 'settlement-off'
  /** The payments code could not load. Reading is unaffected. */
  | 'not-loaded'
  /** No payments shell on this page: other tip paths stay as they are. */
  | 'absent'
  /** This device would refuse to sign at the session's price (too far from
   * the one it remembers, or outside the plausible range): tips from the
   * balance are paused here while `BalanceView.pricePausedUntil` is set. */
  | 'price-paused'
  /** A passkey of the account is being removed, or one changed outside
   * Quilltip (`BalanceView.backupClosed`): the account's tips are stopped
   * until that ends. */
  | 'passkey-change'

/** A receipt the server holds for a tip's request, by its own facts. */
export type FoundTip = {
  amount: Money
  writerName: string
  /** "“Twenty grams”", "a line of “Twenty grams”"; null when unknown. */
  targetLabel: string | null
}

export type TipPhase =
  | { phase: 'idle' }
  /** The server has not answered yet. Nothing is final. */
  | { phase: 'sending'; requestId: string; amount: Money }
  /** The server accepted the tip. It is final: there is no Undo. */
  | { phase: 'sent'; requestId: string; amount: Money }
  /** Nothing was charged: the server refused it, or nothing left the
   * device (`tipOutcome(code)` is 'refused'). */
  | {
      phase: 'failed'
      code: string
      amount: Money
      /** A retry cannot succeed (`refusalIsFinal`): the server and the page
       * disagree, the key is full for this writer, or the server's Tab
       * configuration refuses. The control offers no retry. */
      final?: 'mismatch'
      /** The request the press sent, so a surface knows its own tip after a
       * remount restores this phase. */
      requestId?: string
    }
  /** Sent, and its answer lost: it may have been accepted. Nothing new is
   * sent for it; the same request ends it, as sent, found or refused.
   * `earlier`: it was pressed on an earlier page load, not here, so its end
   * is no answer to a press: the control is idle again, and the end is said
   * once elsewhere (lib/payments/earlierEnds.ts). */
  | { phase: 'checking'; requestId: string; amount: Money; earlier?: true }
  /** A receipt exists for this tip's request and it is not the tip the
   * reader chose: its own facts. Nothing is marked as sent here. */
  | { phase: 'found'; receipt: FoundTip }
  /** It could not be confirmed here whether the tip went through: no
   * promise either way; Balance lists every tip that went through. */
  | {
      phase: 'unconfirmed'
      amount: Money
      /** A previous page's tip. Its words might have changed since. */
      earlier?: true
      /** The request the press sent, as on `failed`. */
      requestId?: string
    }
  /** Checked before sending: nothing was sent. */
  | { phase: 'offline'; amount: Money }
  | { phase: 'needs-funds'; amount: Money; available: Money | null }

/** The keys of a balance that can still tip, or renew with no passkey, and are
 * not this browser's, with the reader they belong to: key ids start again
 * for each balance. */
export type OtherKeys = {
  readerAddress: string
  keyIds: readonly number[]
}

export type BalanceView = {
  /** `unavailable`: payments could not load or answer; reading is unaffected. */
  status:
    | 'loading'
    | 'signed-out'
    | 'none'
    | 'ready'
    | 'closing'
    | 'unavailable'
  /** What a tip can use now, including tips sent from this device.
   * Null until the server answered: never a placeholder zero. Also null in
   * `ready` or `closing` when no price is known (`price` null,
   * `noAmountReason: 'price'`): the dollar value is not known, and `exact`
   * holds the token amount. */
  available: Money | null
  /** Accepted tips not yet paid on chain, at their own dollars. */
  pending: Money | null
  /** This device holds a key that can tip without a prompt. */
  deviceReady: boolean
  /** `checking`: this device holds an approval, but no ledger could be
   * read to check its end; it waits rather than ask for a new one. */
  device: 'loading' | 'checking' | 'ready' | 'needs-setup' | 'unavailable'
  /**
   * Why the device is in that state (`lib/tab-ui/key-plan.ts`
   * `DeviceKeyView['kind']`: `none`, `expired`, `pending`, ...), for the tip
   * button's words ("Set up to tip $1", "Renew to tip $1"). Null until read.
   */
  deviceKind?: DeviceKind | null
  /** Why this browser cannot hold a key for tipping, when it cannot:
   * no lock across tabs, or no storage. Null otherwise. */
  deviceCause?: 'no-lock' | 'no-storage' | null
  /** The other devices that can still tip from an open balance (none: an
   * empty list). Absent while this browser's own keys are not read, so its
   * own key is never taken for another device's. */
  otherKeys?: OtherKeys
  /** Set while this device would refuse to sign at the session's price
   * (lib/payments/signBounds.ts `pricePausedUntil`): the Unix ms when the
   * remembered price's day ends, or Infinity when no end is known here (an
   * implausible price, or a memory past its day). Null otherwise. Read it
   * as a flag; it is never shown as a time. */
  pricePausedUntil?: number | null
  /**
   * The kinds of money in this balance (convex/balance.ts `pots`):
   * `practice`, practice money from Quilltip and none of the reader's own
   * worth a cent (the figure is then `practiceLeft`, exact); `own`, the
   * reader's own money, which is every reader who never had practice
   * money; `both`, the two in one figure. Absent until the server answers;
   * null when it has no balance for a reader whose practice money never
   * started.
   */
  holds?: 'practice' | 'own' | 'both' | null
  /**
   * Practice money left, counted in cents: exact, never converted,
   * and for `practice`, less tips still sending here. Null when the
   * reader has none counted in cents. Its tokens are never shown.
   */
  practiceLeft?: Money | null
  /**
   * For the first receipt: the one tip the server lists for this balance,
   * and what a gift from Quilltip holds. Set only while every figure is the
   * server's own (practice money counted in cents, nothing sending here).
   * One listed id is not proof that no earlier tip exists: say the gift only
   * where the money left and that tip add up to it.
   */
  onlyTip?: { requestId: string; gift: Money }
  /**
   * Practice money for this reader (convex/balance.ts `practice`): whether
   * it started (the first grant was sent, or a granted key is indexed; never
   * undone), whether this browser holds a live practice key, whether grants
   * are on, and whether a grant waits for the index. Null with no balance
   * session.
   */
  practice?: {
    started: boolean
    keyHere: boolean
    /** Grants are on for this deployment (testnet, switched on, settings
     * valid). False: nothing offers or promises practice money. */
    grantsOn: boolean
    /** One of the reader's money grants waits for Stellar testnet's index:
     * the daily gift is asked for again only once this turns false. */
    grantWaiting: boolean
    /** Practice money again can be asked for from this phone now, and a
     * press sends this back (`practice.grantDaily`). Absent: nothing to
     * offer now, whatever the reason; it says nothing of a later one. */
    refillFor?: string
    /** The same where this phone's own practice key cannot take it (it has
     * none, or one that is full or no longer the newest): the press brings
     * a new key. Never beside `refillFor`. */
    refillNew?: {
      refillFor: string
      /** Until when (ms) this session may bring that key; null: the passkey
       * is asked for first. The server's clock, and the answer can be kept
       * past that time. */
      signedInUntil: number | null
    }
    /** The account never had its first gift, and one would be given now: the
     * first tip may start again, signed in with this passkey only
     * (`practiceOffer.firstTipAgain`). */
    first?: string
    /** Only beside `first`: the account did not open. The start asks for it
     * before the gift. */
    unopened?: true
    /** The reader's passkey account did not open, with or without a gift sent
     * to it. Only while `accountAddress` is null: a wallet linked instead is
     * the reader's account. Absent: it is open, its first try goes on, or
     * there is none.
     * - `soon`: tried again by itself within minutes.
     * - `trying`: those tries failed, and its gift was sent: tried again each
     *   hour, for about a day.
     * - `ended`: not tried again by itself. The reader can ask
     *   (`passkeyAccountStore.retryMyAccount`), which answers false for an
     *   account that no try can open.
     * - `waits`: a saved first tip waits with it. It opens when that tip is
     *   sent. */
    opening?: 'soon' | 'trying' | 'ended' | 'waits'
  } | null
  limits: {
    perTip: Money
    dailyLeft: Money
    minTip: Money
    defaultTip: Money
  } | null
  /** The quick amounts beside the tip button, within every limit. */
  amounts: Money[]
  /** Why no amount fits now, when none does. `price`: no price is known to
   * convert the balance with, so no amount is known to fit. */
  noAmountReason: 'cap' | 'daily' | 'balance' | 'price' | null
  /**
   * Tips accepted but slower than the expected settlement time are lagging.
   * `accepting`: the server accepts tab tips now by the client's clock
   * (`acceptsTabTipsAt`); false while settlement is off, the deployment is
   * not ready, or the Tab state is older than the server's limit. Absent
   * counts as `enabled`.
   */
  settlement: {
    enabled: boolean
    expectedWithinMs: number
    accepting?: boolean
  }
  /**
   * Set while a passkey of the account is being removed, or after one changed
   * outside Quilltip. Absent means open. `act`: the reader has a step to do or
   * a reason to read; `wait`: Quilltip finishes by itself. Tips and new
   * practice money are refused in both.
   */
  backupClosed?: BackupClosedState
  online: boolean
  network: 'testnet'
  /** The exact token amount of `available`. Null until read. */
  exact?: { token: 'XLM'; available: string } | null
  /**
   * The price the converted `available` used: one token's dollar price,
   * exact to four decimals ("$0.1273"), and when it was read. Null when the
   * balance is not converted or no price is known.
   */
  price?: { perToken: Money; asOf: number } | null
  /**
   * When these figures were last known current (client time): it advances
   * while online and stops when offline, so a screen can say how old they
   * are. Null until read.
   */
  asOf?: number | null
  /**
   * While `closing`: when the withdrawal unlocks, from the chain's unlock
   * ledger and the session's ledger read (`withdrawUnlock`,
   * lib/payments/format.ts). `ready`: the unlock ledger is reached.
   * `overdue`: the estimated day has passed and the ledger has not, so the
   * screen says "soon", never a past date. `unlocksAt` (ms) and
   * `unlocksAround` (the day) are null when there is no estimate. Absent in
   * every other status.
   */
  closing?: {
    ready: boolean
    overdue: boolean
    unlocksAt: number | null
    unlocksAround: string | null
  } | null
}

export type ActivityItem = {
  id: string
  requestId: string | null
  role: 'reader' | 'writer'
  /** For a tip sent, who is paid. */
  counterparty: { name: string; username: string | null }
  /** Only for a tip sent on a text that Quilltip put up itself: what it is,
   * and who wrote a library text. `counterparty` is then Quilltip; `author`
   * is never who is paid. */
  credit?: { kind: 'sample' } | { kind: 'library'; author: string }
  /** `id`: the article's id, so a screen can find this reader's tips on
   * it; null where the server gave none. */
  article: { id: string | null; title: string; href: string | null }
  /** The tipped line as a list row shows it; null for the article. */
  passage: string | null
  /** All of the tipped line, only where `passage` is shortened. */
  passageWhole?: string
  /** The tip as chosen, in dollars at tip time. */
  amount: Money
  /** The writer's share; null while sending (unknown until accepted). */
  net: Money | null
  /** What has been paid on chain for this tip (all once paid, part of a
   * tip paid short), and the writer's share of it. */
  paid: Money
  paidNet: Money
  /** The platform's 2.5% of this tip (`amount - net`), exact; null while
   * sending. */
  fee: Money | null
  /** What of the tip is not paid on chain (`amount - paid`), and the
   * writer's share of it (`net - paidNet`). Zero once paid in full. */
  unpaid: Money
  unpaidNet: Money | null
  status: 'sending' | 'sent' | 'on-chain' | 'not-paid'
  reason: NotPaidReason | null
  at: number
  /** Accepted, not on chain, and older than settlement normally takes. */
  lagging: boolean
  /** A tip kept unsent through an account switch: it waits for its
   * reader to send it (`paymentsActions.sendWaiting`). */
  waiting?: true
  /** With `waiting`: as good as too old to be sent, so no press is offered
   * for it any more. */
  late?: true
  /** Signed and sent, with no answer yet past the first moments: its
   * outcome is not known until the server answers for its request id. */
  checking?: true
  /** A tip of an earlier page load that was not sent, told once: no money
   * moved, and no server lists it. */
  notSent?: true
  /** With `notSent`: its reader pressed "Send", and that press sent nothing.
   * No words about a charge: the same tip may have gone out by another press,
   * and is in this list then. */
  stopped?: true
  /** A tip of an earlier page load that is over, told once: nobody can tell
   * whether it was sent, and no server lists it. */
  lost?: true
  /** Kept through a sign-out with no words of its own: no writer, no
   * line, a plain title (`KEPT_TITLE`). */
  kept?: true
  txHash: string | null
  /** The exact token amounts, for the detail view. A null `token` is an
   * asset the server does not know: its amount is never shown as another's
   * (`formatExactAmount`). */
  exact: { token: AmountAsset; gross: string; net: string } | null
}

export type ActivityView = {
  status: 'loading' | 'ready' | 'unavailable'
  items: ActivityItem[]
  canLoadMore: boolean
  /** A further page is loading (the first load is `status: 'loading'`). */
  loadingMore?: boolean
  loadMore(): void
  /** The same list with the tips of earlier page loads that were not sent,
   * or of which nobody can tell whether they were:
   * for Balance alone (`useActivity('reader')`), while it is open and there
   * is one. No list of the tips a reader sent holds them. */
  withNotSent?: ActivityView
}

/**
 * Figures exist only when `status` is `ready`; otherwise they are `null`.
 * `none`: signed in, never published and never received a tip, so there
 * are no earnings to show (not earnings of zero).
 */
export type EarningsView = {
  status: 'loading' | 'signed-out' | 'none' | 'ready' | 'unavailable'
  /** Has published or received a tip: true (`ready`), false (`none`), null
   * while not known (loading, signed out, unavailable). */
  isWriter?: boolean | null
  pending: Money | null
  /** Paid on chain and collectable now. */
  available: Money | null
  /** Already in the writer's wallet. */
  collected: Money | null
  total: Money | null
  onHold: Money | null
  notPaid: Money | null
  counts: {
    pending: number
    onHold: number
    notPaid: number
    settled: number
  } | null
  /** Some pending tips are older than settlement normally takes. */
  lagging: boolean
  /**
   * When the oldest tip still on its way was accepted (server time), so a
   * screen can apply the lag rule itself; null when nothing is pending or
   * not read yet.
   */
  oldestPendingAt?: number | null
  exact: { token: 'XLM'; available: string; collected: string } | null
  /** `available` also counts tips in another asset than that of `exact`, so
   * those dollars are not what `exact.available` is worth. */
  availableMixed?: boolean
  /**
   * The wallets the writer's articles pay (`convex/earnings.ts`,
   * `walletsOf`): `earlier`, a wallet the writer changed from that some
   * articles still pay; `current`, whether any article pays the verified
   * wallet; `complete` false when not every article was read. Null while
   * not read, and from a server that does not say.
   */
  wallets?: {
    earlier: string | null
    current: boolean
    complete: boolean
  } | null
  /** Money in and out besides tips, for a writer and for a reader who never
   * wrote. Null while not read, and from a server that does not list it. */
  moves?: MoneyMoves | null
  /** As `BalanceView.asOf`. */
  asOf?: number | null
}

/** What a press was when it began: its surface gives all of it, or nothing. */
export type PressFacts = {
  /** When, on the wall clock. A busy page handles a press late, and one made
   * before an earlier tip had its result is no tip
   * (lib/payments/pressAfterResult.ts); a first tip's press can be minutes
   * old, and an old press signs nothing (`pressTooOld`). */
  at: number
  /** That same moment on the page's clock (`performance.now()`), null where
   * the page has none. The wall clock can be set back and the page's can stand
   * still while the computer sleeps, so a press is as old as the older of the
   * two says. */
  steady: number | null
  /** The reader's tip number as the page knew it then, null when it was not
   * read (lib/payments/tipNumber.ts). */
  seenRevision: string | null
  /** The surface kept the press and sends it later. */
  waited: boolean
}

export type TipController = {
  /**
   * The target this controller sends for, when it sends: computed from the
   * control's registration, so for a moment after the control's target
   * changes it can still be the previous one. A control compares it with
   * what it shows before it sends. Absent on controllers that never send.
   */
  target?: TipTarget
  /** Drawn as it was for a session that is over, while its reader's new one
   * has no answer yet (`heldController`, runtime.ts). A press on it waits in
   * the store for 3 s. A first tip is not handed to it: that queue would drop
   * its older press, and keeps neither its price nor its request. */
  held?: true
  state: TipPhase
  /** The amount the tip button states and sends; null when none fits. */
  amount: Money | null
  /** Why the control cannot send now, with no figure in token units. */
  blocked: 'cap' | 'daily' | 'balance' | 'price' | 'choose' | null
  amounts: Money[]
  setAmount(cents: Cents): void
  /** Sends the chosen amount from the balance. Ignored while sending,
   * while not known, and when the last tip could not be confirmed.
   * `pressPriceUsd`: XLM's price in USD when the reader pressed, when that
   * press was
   * earlier than this send (a first tip, handed to the bar once its
   * account is ready). The signer judges the tip against it, never
   * against the price at the send.
   * `first`: the first tip's request from its gift ask, used only when this
   * send is that same tip.
   * With `PressFacts`: what the press was when it began. Nothing given: a
   * press of now, with no number. */
  tip(
    options?: PressFacts & { pressPriceUsd?: number; first?: FirstTipRequest }
  ): Promise<void>
  /** After a tip that could not be confirmed here, the reader's separate,
   * deliberate choice to tip again: the control leaves that state, and the
   * surface's ordinary press that follows sends a new tip. Does nothing in
   * any other phase. */
  tipAgain?(): Promise<void>
  reset(): void
  /** False while the balance, the device or the article check is loading;
   * signed out, while the price (`signedOut`) has not been read here yet. */
  ready: boolean
  /** Signed in and the payments code is still loading: show the control. */
  warming: boolean
  /** A tap waits for the payments code; it is sent once, when ready, if
   * that is within 3 s and its amount is offered then. */
  queued: boolean
  /** An early tap was dropped and nothing was sent: it waited more than
   * 3 s, or the amount pressed is not offered when the control is ready.
   * True until the control is pressed again. A control blocked for another
   * reason keeps that reason instead. `'earlier'`: it was dropped because an
   * earlier tip of this reader had no result when it was made. That tip may
   * have gone through, so "nothing sent" would be read as its failure.
   * 'wallet': only the linked wallet changed under the press. */
  missed: boolean | 'earlier' | 'wallet'
  /** Null when this reader can tip here from the balance. */
  unavailable: UnavailableReason | null
  /**
   * A signed-out visitor's offer, from public data only (the minimum tip,
   * the per-tip cap and the current price): `amount` is the default and
   * `amounts` the ladder, so the button can state an amount and open
   * sign-in. Always present: null when signed in, where the person's own amounts are
   * then `amount` and `amounts`, which stay null and empty while signed out.
   * A choice made here (`setAmount`) carries into the signed-in amounts and
   * is never raised.
   */
  signedOut: { signedOut: true; amount: Money; amounts: Money[] } | null
}

/** What each screen reads. The live provider and the fixture supply it. */
export type PaymentsRuntime = {
  useBalance(): BalanceView
  /** `id`: a control id the caller keeps across remounts (one per target),
   * so a control drawn again reads the same phase. */
  useTip(target: TipTarget, meta: TipMeta, id?: string): TipController
  useActivity(role: 'reader' | 'writer'): ActivityView
  useEarnings(): EarningsView
  /** Practice money again for a passkey account
   * (`hooks/payments/usePracticeAsk.ts`), for a fixture. Absent: the live
   * ask. */
  usePracticeAsk?(): RefillAsk | null
}

/** Shown on the optimistic activity row until the server answers. */
export type TipMeta = {
  articleTitle: string
  writerName: string
  /** For a text that Quilltip put up itself, as on an accepted tip. */
  credit?: ActivityItem['credit']
  href: string | null
  /** The share code of the link the reader arrived by (`/p/<code>`): sent
   * with the tip so the sharer's count sees it. Never changes the tip. */
  shareCode?: string
  /** The writer's payout address, as the article page was rendered with:
   * the browser signs a tip to this address only. */
  payTo?: string
}
