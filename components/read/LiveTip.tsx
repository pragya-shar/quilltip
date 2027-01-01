'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  formatMoney,
  tipTargetOf,
  useBalance,
  useTip,
  type BalanceView,
  type Money,
  type TipController,
  type TipMeta,
  type TipTarget,
  type UnavailableReason,
} from '@/hooks/read/payments'
import { creditOnTip } from '@/lib/payments/credit'
import { pageLoad } from '@/lib/payments/pageLoad'
import { leftTips } from '@/lib/payments/leftTips'
import { earlierEnds } from '@/lib/payments/earlierEnds'
import { targetKey } from '@/lib/payments/target'
import { tipNumber } from '@/lib/payments/tipNumber'
import {
  endedUnderPress,
  mayBecomeTip,
  walletChangeOnly,
} from '@/lib/payments/pressAfterResult'
import { paymentsStore, readerOf, requestEngine } from '@/lib/payments/store'
import { useFirstTip } from '@/shell/firstTipState'
import { labelAmount } from '@/system/money/tip'
import { useProfile } from '@/hooks/profile/useProfile'
import {
  ADD_MONEY_LATER,
  dockAddMoney,
  type DockAddMoney,
} from '@/lib/pocket/addMoneyWay'
import { dockRefillOf } from '@/lib/pocket/practiceRefill'
import { usePracticeRefill } from '@/lib/pocket/usePracticeRefill'
import { usePracticeAsk } from '@/hooks/payments/usePracticeAsk'
import { TIPPING_STOPPED } from '@/components/pocket/stoppedWords'
import { devicePressOf, KIND_WAIT_MS } from './practicePress'
import { earlierWords } from './earlierWords'
import { useDayLimit } from './dayLimit'
import { useLineTip } from './lineTip'
import { heldWays } from './heldWays'
import { setUpOf } from './setUpWords'
import { sentWords } from './sentWords'
import {
  keyCheckOf,
  type DeviceCause,
  type KeyCause,
  type KeyHold,
} from './protectedKey'
import {
  EARLIER_CHECKING,
  OWN_CHECKING,
  refusalWords,
  type ReadRefusal,
} from './refusalWords'
import { useEarlierLoad } from './earlierLoad'
import { LiveBoundary } from './LiveBoundary'
import {
  paidLines,
  pendingForChoice,
  type RecentOutcome,
} from './pendingElsewhere'
import {
  heldShown,
  noteOwnIds,
  noteSentHere,
  sentByThisPage,
  useHeldChoice,
  usedByThisPage,
} from './heldChoice'
import { RecentOutcomesRead } from './RecentOutcomesRead'
import { tipOutcome, type TipOutcome } from './tipOutcome'
import {
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_FIGURE,
  PRICE_PAUSE_WORDS,
} from '@/lib/payments/pricePause'
import type { ChosenLine } from './LineEngine'
import type { TippedLine } from '@/hooks/read/tippedLines'
import type { IslandArticle } from './readModel'
import { PassageHeatSlot } from './PassageHeatSlot'
import { useSlotWatch } from './slotWatch'

/** What the money layer says for the tip bar, once its code has loaded. */
export type LiveTipValue = {
  tip: TipController
  balance: BalanceView
  /**
   * Whether a press of the reader here, begun at `at` (the wall clock), may
   * still become a tip (lib/payments/pressAfterResult.ts): not while an
   * earlier tip of theirs has no result, and not when it got its result
   * after the press began. The bar asks for a press it keeps, at the press
   * and again when it hands it over, with the tips that had no answer yet as
   * it was made (`stood`, hooks/read/useEarlyPress.ts `tipsStood`).
   */
  mayTip?: (at: number, stood: string | null) => boolean
  /** The wallet alone changed under an already stopped press. Words only. */
  changedWallet?: (at: number, down: string, up: string) => boolean
  /**
   * Whether a tip of the reader here got its end while a press was held, or
   * nobody can say (lib/payments/pressAfterResult.ts `endedUnderPress`): the
   * press began at `at` with `down` as the tips that had no answer, and is
   * released with `up`. The bar asks for a press on a button that is ready,
   * which is otherwise a tip of its own beside one that still stands. Beside a
   * first tip that is saved it is none: the bar had not said so yet.
   */
  endedUnder?: (at: number, down: string | null, up: string | null) => boolean
  /**
   * The tip number of the reader here as this page knew it at `at`, a
   * moment on the page's clock (`performance.now()`): the present number
   * where the page took it in before `at`; null where it was not read, or
   * came at `at` or later. The bar asks as a finger or a key goes down,
   * with the event's own time (a busy page can get to a finger after a new
   * number came), and sends the press with that answer
   * (`TipController.tip`).
   */
  revision?: (at: number) => string | null
  /** A button's amount in the layer's short form: "$1", "$0.50". */
  short: (amount: Money) => Money
  /**
   * What a failure means (`tipOutcome`), worked out here so the table of
   * codes loads with this code, not with the page. Null when not failed.
   */
  outcome: TipOutcome | null
  /** Why a refused tip was refused, and the one thing that helps
   * (`refusalWords`). Null when not refused. */
  refusal?: ReadRefusal | null
  /**
   * Whether this browser can hold a protected quick-tip key
   * (`protectedKey.ts`). `no` turns the set-up into the choices sheet: a
   * set-up cannot finish here.
   */
  keyHold: KeyHold
  /** Why it cannot, when `keyHold` is 'no' and the evidence says. */
  keyCause: KeyCause
  /**
   * The price pause's words for the bar, loaded with this code, not with
   * the page: before a press, and when the pause is met only at a press.
   */
  pause?: { before: string; atPress: string; figure: string }
  /** The words while the account's tips are stopped (`passkey-change`):
   * whether "Tip from wallet" stands under them, which works, and whether
   * a press sent nothing for the stop. */
  stop?: (wallet: boolean, unsent: boolean) => string
  /**
   * A few words for a reader who cannot tip here from the balance, or whom
   * a limit stops, by reason; any other reason says tipping is not
   * available now.
   */
  words?: Partial<
    Record<UnavailableReason | NonNullable<TipController['blocked']>, string>
  >
  /**
   * The way forward when no amount fits (`dockAddMoney`): the add-money
   * sheet, or a line for an account that cannot add money (a passkey
   * account, which no wallet can fund, or only practice money), or, where
   * the server offers it, practice money again (`DockRefill`: one press, no
   * sheet); null until the account kind is known. Absent: an account a
   * wallet funds.
   */
  addMoney?: DockAddMoney
  /**
   * What a press of this amount on the set-up button does, for a passkey
   * account (which no wallet can set up): true, it sends from practice
   * money through this phone's key step (`sendsFromPracticeHere`); else the
   * line the bar shows in the button's place (`dockAddMoney`'s). Null for
   * any other account, or before the kind is known: the set-up, as before.
   */
  devicePress?: (amount: Money | null) => true | string | null
  /** The mark of this load of the page (lib/payments/pageLoad.ts): a press
   * on that button is taken with it, and sends on no other load. */
  load?: () => string
  /** The words for this reader's earlier tips still being checked. */
  earlier?: (count: number) => ReactNode
  /** The request of a first tip on its way here, or of the earlier one that
   * `heldChoice` speaks of: not counted among the other tips. */
  firstRequest?: string
  /**
   * A tip for the present choice (the same line or article, the same
   * amount) made before: made on another device, here before a reload, or
   * by a press of this page that stopped. While it has no outcome the
   * button reads as that tip being checked (`said` is what the status says
   * for it); for a moment after it was accepted, it reads Sent. Either way
   * it takes no press: the server would refuse one (`TAB_TIP_PENDING`).
   * The amounts stay. Null: the usual button.
   */
  heldChoice?: { face: 'checking' | 'sent'; said: string | null } | null
  /**
   * How that tip ended, in a sentence that stands in the bar until the
   * reader changes the amount or the line, or presses. Null when it has
   * not ended here, or its end is not known.
   */
  heldEnd?: string | null
  /** The reader moved on from it. */
  onHeldEndRead?: () => void
  /**
   * The lines this reader has paid for on this article (accepted or
   * settled tips), for the marks of a later visit. Undefined until the
   * read answers, and when it fails.
   */
  tippedLines?: TippedLine[]
  /** An accepted tip's sentence (`sentWords`), for its amount. */
  sent?: (amount: Money, writer: string) => string
  /** What the bar offers a reader whose balance cannot pay here yet. */
  ways: typeof heldWays
  /** The set-up button's words and its sheet's verb (`setUpOf`). */
  setUp?: ReturnType<typeof setUpOf>
}

/** A build with the first-tip path on (NEXT_PUBLIC_FIRST_TIP=passkey). */
const FIRST_TIP = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

const PAUSE = {
  before: PRICE_PAUSE_WORDS,
  atPress: PRICE_PAUSE_AT_PRESS,
  // Beside the bar's balance figure, drawn at the remembered price.
  figure: PRICE_PAUSE_FIGURE,
}

// The balance says why, and what there is to do, under the same first
// sentence (`TippingStopped`).
const stopWords: NonNullable<LiveTipValue['stop']> = (wallet, unsent) =>
  `${unsent ? 'Nothing was sent. ' : ''}${
    wallet ? 'Tips from your balance are on hold' : TIPPING_STOPPED
  }. See your balance.`

const WORDS: LiveTipValue['words'] = {
  'passkey-change': stopWords(false, false),
  closing: 'Your balance is closing',
  'settlement-off': 'Tipping is paused',
  cap: 'Above your limit for one tip',
  daily: 'You have reached today’s tipping limit',
}

export type LiveTipProps = {
  article: IslandArticle
  passage: ChosenLine | null
  /** The page came with no price for its tip button: signed out, the engine
   * is asked for one now, not when a line is chosen. */
  unpriced?: boolean
  /** Each new reading, and null when this unmounts. */
  onLive: (live: LiveTipValue | null) => void
}

const NONE: readonly (readonly string[])[] = []

const short = (amount: Money): Money => ({
  ...amount,
  display: formatMoney(amount.cents, { short: true }),
})

/** `LiveTipValue.mayTip`, for the reader this browser holds now. */
const mayTip = (at: number, stood: string | null) => {
  const reader = readerOf(paymentsStore.get().session)
  return reader === null || mayBecomeTip(reader, at, stood)
}

const changedWallet = (at: number, down: string, up: string) => {
  const reader = readerOf(paymentsStore.get().session)
  return reader !== null && walletChangeOnly(reader, at, down, up)
}

/** `LiveTipValue.revision`, for the reader this browser holds now. */
const revision = (at: number) => tipNumber.at(paymentsStore.get().session, at)

/** `LiveTipValue.endedUnder`, for the reader this browser holds now. */
const endedUnder = (at: number, down: string | null, up: string | null) => {
  const reader = readerOf(paymentsStore.get().session)
  return reader !== null && endedUnderPress(reader, at, down, up)
}

/**
 * The tip bar's money layer: `useTip` and `useBalance` for the article or
 * the chosen line, reported to the bar, which draws everything. This is the
 * only part of the bar that imports the layer's runtime, so it loads after
 * the page (`liveTipLoader.ts`), never in the first load; the bar draws
 * from the server's first paint until it reports.
 * The same profile read gates the writer's passage totals.
 */
export function LiveTip({
  article,
  passage,
  unpriced = false,
  onLive,
}: LiveTipProps) {
  // First: before the report below replaces the first paint's button.
  useSlotWatch()
  const balance = useBalance()
  const profile = useProfile()
  const passkey = profile.status === 'ready' ? profile.passkeyAccount : null
  // The account's kind with no answer within KIND_WAIT_MS: the bar says
  // plainly that tipping is not available now, never a busy line without
  // end (`devicePressOf`); one that is only slow answers well before.
  const [kindLate, setKindLate] = useState(false)
  useEffect(() => {
    setKindLate(false)
    if (passkey !== null) return
    const late = setTimeout(setKindLate, KIND_WAIT_MS, true)
    return () => clearTimeout(late)
  }, [passkey])
  const target = useMemo<TipTarget>(
    () =>
      // The island loads this only for a valid article id.
      tipTargetOf(
        article.id,
        passage
          ? {
              text: passage.text,
              startOffset: passage.startOffset,
              endOffset: passage.endOffset,
            }
          : undefined
      ) as TipTarget,
    [article.id, passage]
  )
  // Set only for a text that Quilltip put up itself.
  const credit = useMemo(() => creditOnTip(article), [article])
  const meta = useMemo<TipMeta>(
    () => ({
      articleTitle: article.title,
      writerName: article.writer.name,
      ...(credit ? { credit } : {}),
      href: article.href,
      // The only writer the browser will sign this tip to.
      ...(article.writer.payTo ? { payTo: article.writer.payTo } : {}),
    }),
    [
      article.title,
      article.writer.name,
      credit,
      article.href,
      article.writer.payTo,
    ]
  )
  // One control id per target, kept across a remount of this code (after a
  // throw and Try again), so a tip on its way keeps its phase.
  const targetId = targetKey(target)
  const controlId = `read:${targetId}`
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().session,
    () => null
  )
  // A tip pressed before the page was loaded again is not this page's: the
  // bar is idle, and says of it what the server answers.
  const earlier = useEarlierLoad(
    useDayLimit(
      useLineTip(useTip(target, meta, controlId), controlId, article.id)
    ),
    session,
    article.id,
    targetId
  )
  const { tip } = earlier
  const wantsPrice =
    unpriced && article.tippable !== false && tip.unavailable === 'signed-out'
  useEffect(() => {
    if (wantsPrice) requestEngine()
  }, [wantsPrice])
  const outcome =
    tip.state.phase === 'failed' ? tipOutcome(tip.state.code) : null
  // The reader's tips on this article: an optional read. Not known (not
  // answered, or failed) holds nothing back. The server refuses a repeat
  // for the same choice too, also one pressed before this read answers, so
  // a press does not wait for it: a refused press ends in the
  // `TAB_TIP_PENDING` words.
  const [recent, setRecent] = useState<readonly RecentOutcome[]>()
  const recentUnread = useCallback(() => setRecent(undefined), [])
  const onWay = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().pending[article.id] ?? NONE,
    () => NONE
  )
  // The ids this page used itself are never called an earlier tip, and a
  // tip whose Sent the bar has shown is not shown again by the read.
  const present =
    'requestId' in tip.state ? (tip.state.requestId ?? null) : null
  noteOwnIds(present, onWay)
  if (tip.state.phase === 'sent') noteSentHere(present)
  const choice = {
    articleId: article.id,
    line: target.kind === 'passage' ? target.passage : null,
    amountCents: tip.amount?.cents ?? null,
  }
  // A first tip on its way here: the server may have made its row inside the
  // gift's call, and the read can bring that row before the gift's reply. It
  // is this same request, so it is never counted as an earlier tip, and never
  // holds its own send, nor the moment between the hand-over and "Sending".
  // From then on it is a request this page used. Any other open tip for this
  // choice still holds.
  const firstTip = useFirstTip(article.id)
  useSyncExternalStore(leftTips.subscribe, leftTips.version, () => 0)
  const firstRequest =
    firstTip.phase === 'ready'
      ? firstTip.first?.requestId
      : firstTip.phase === 'opening' || firstTip.phase === 'handed'
        ? firstTip.requestId
        : undefined
  const holdTrack = useHeldChoice({
    recent,
    choice,
    idle: tip.state.phase === 'idle',
    session,
    own: usedByThisPage,
    // One this browser asked for and stopped waiting for: the next press of
    // this tip goes under it (lib/payments/leftTips.ts).
    // Or a tip of an earlier page load that this page asks about itself.
    shown: (id) =>
      (id === firstRequest && !usedByThisPage(id)) ||
      sentByThisPage(id) ||
      // Not while a tip under it is on its way in this browser: the entry
      // speaks for the older press that stopped, not for that one.
      (leftTips.has(session, id) && !onWay.some((ids) => ids.includes(id))) ||
      earlierEnds.knows(id),
  })
  const held = heldShown(
    holdTrack,
    tip.amount ? sentWords(short(tip.amount), article.writer.firstName) : null
  )
  const heldFace = earlier.checking ? 'checking' : held.face
  const heldSaid = earlier.checking ? EARLIER_CHECKING : held.said
  const heldEnd = held.end ?? earlier.end
  const onHeldEndRead = held.end ? holdTrack.endRead : earlier.onRead
  const heldChoice = useMemo<LiveTipValue['heldChoice']>(
    () => (heldFace ? { face: heldFace, said: heldSaid } : null),
    [heldFace, heldSaid]
  )
  // A press refused for a request this page sent itself: not "earlier".
  const refusedForOwn =
    tip.state.phase === 'failed' &&
    tip.state.code === 'TAB_TIP_PENDING' &&
    pendingForChoice(recent, choice, usedByThisPage)?.own === true
  const tippedLines = useMemo(
    () => paidLines(recent, article.id),
    [recent, article.id]
  )
  // Checked only where it decides something: a reader this device is not
  // set up for. A key that works here needs no check.
  const deviceKind = balance.deviceKind ?? null
  // The layer's reason, when it gives one.
  const deviceCause: DeviceCause = balance.deviceCause
  const needsCheck = !balance.deviceReady && deviceKind !== null
  // The answer for the device kind it was checked for: a new kind (a key
  // made, a store that opened) is checked again, and reads as checking
  // until it answers.
  const [checked, setChecked] = useState<{
    kind: string
    hold: KeyHold
    cause: KeyCause
  } | null>(null)
  useEffect(() => {
    if (!needsCheck || deviceKind === null) return
    let current = true
    // keyCheckOf never rejects; the catch is a last guard, so the bar can
    // never be left checking.
    void keyCheckOf(deviceKind, undefined, deviceCause)
      .catch(() => ({ hold: 'unknown' as const, cause: null }))
      .then(({ hold, cause }) => {
        if (current) setChecked({ kind: deviceKind, hold, cause })
      })
    return () => {
      current = false
    }
  }, [needsCheck, deviceKind, deviceCause])
  // The bar offers the set-up, but the device reading has not come: the
  // answer is not known yet, so a press waits for it.
  const deviceLoading =
    tip.unavailable === 'device' &&
    deviceKind === null &&
    balance.device === 'loading'
  // No Web Locks, as the layer reads it, is final: the answer is "no" from
  // the first report, so the bar never says Set up here.
  const lockMissing =
    deviceKind === 'storage-unavailable' && deviceCause === 'no-lock'
  const shownHold: KeyHold = lockMissing
    ? 'no'
    : deviceLoading
      ? 'checking'
      : !needsCheck
        ? 'unknown'
        : checked?.kind === deviceKind
          ? checked.hold
          : 'checking'
  const keyCause: KeyCause = lockMissing
    ? 'no-lock'
    : shownHold === 'no' && checked?.kind === deviceKind
      ? checked.cause
      : null
  // Practice money again, in the slot where the add-money line would
  // stand: one press asks, and when the balance covers the tip the bar
  // draws its tip button there, for the same line and amount. The bar draws
  // it where no amount fits, or in place of this phone's line (never in a
  // browser that cannot keep the key the press brings).
  const ask = usePracticeAsk()
  const devicePress = useMemo(
    () => devicePressOf(balance, passkey, kindLate),
    [balance, passkey, kindLate]
  )
  const refillDrawn =
    tip.unavailable === 'device'
      ? shownHold !== 'no' &&
        typeof devicePress(tip.amount ?? balance.limits?.defaultTip ?? null) ===
          'string'
      : tip.unavailable !== 'passkey-change' &&
        (tip.unavailable === 'no-balance' || tip.blocked === 'balance')
  const refill = usePracticeRefill(balance, passkey, ask, true, refillDrawn)
  const refillSlot = refill.view ? dockRefillOf(refill.view) : null
  const refillState = refillSlot?.state
  const refillSaid = refillSlot?.line
  const refillPress = refill.press
  useEffect(() => {
    const way = dockAddMoney(balance, passkey)
    const addMoney: DockAddMoney =
      refillState && way !== 'add' && way !== null
        ? {
            refill: {
              state: refillState,
              line: refillSaid,
              fine: ADD_MONEY_LATER,
              onPress: refillPress,
            },
          }
        : way
    onLive({
      tip,
      balance,
      short,
      mayTip,
      changedWallet,
      endedUnder,
      revision,
      outcome,
      refusal:
        tip.state.phase === 'failed' && outcome === 'refused'
          ? {
              ...refusalWords(tip.state.code, {
                amount: labelAmount(short(tip.state.amount)),
                writer: article.writer.firstName,
                canAdd: addMoney === 'add',
                canSetUp: passkey === false,
              }),
              ...(refusedForOwn ? { words: OWN_CHECKING } : null),
            }
          : null,
      keyHold: shownHold,
      keyCause,
      pause: PAUSE,
      stop: stopWords,
      words: WORDS,
      addMoney,
      earlier: earlierWords,
      firstRequest: firstRequest ?? earlier.checking ?? undefined,
      heldChoice,
      heldEnd,
      onHeldEndRead,
      tippedLines,
      sent: (amount, writer) => sentWords(short(amount), writer),
      ways: heldWays,
      setUp: setUpOf(balance.deviceKind),
      devicePress,
      load: pageLoad.mark,
    })
  }, [
    tip,
    balance,
    outcome,
    shownHold,
    keyCause,
    passkey,
    devicePress,
    refillState,
    refillSaid,
    refillPress,
    onLive,
    article.writer.firstName,
    firstRequest,
    earlier.checking,
    heldChoice,
    heldEnd,
    onHeldEndRead,
    refusedForOwn,
    tippedLines,
  ])
  useEffect(() => () => onLive(null), [onLive])
  // An account whose first gift never came: the bar offers the first tip
  // again, for as long as the server says so. One that did not open is asked
  // for first (`unopened`).
  const reader = session?.split('|')[0]
  const first = FIRST_TIP ? balance.practice?.first : undefined
  const unopened = balance.practice?.unopened
  useEffect(() => {
    if (!reader || !first) return
    const again = { user: reader, credentialId: first, unopened }
    const say = (from: typeof again | null) =>
      void import('@/shell/firstTip').then(({ firstTipWriter }) =>
        firstTipWriter.startAgain(from, 'gift')
      )
    say(again)
    return () => say(null)
  }, [reader, first, unopened])
  return (
    <>
      <LiveBoundary retry onError={recentUnread}>
        <RecentOutcomesRead articleId={article.id} onOutcomes={setRecent} />
      </LiveBoundary>
      {profile.status === 'ready' &&
      profile.saved.username === article.writer.username ? (
        <PassageHeatSlot key={article.id} articleId={article.id} />
      ) : null}
    </>
  )
}
