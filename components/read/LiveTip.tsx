'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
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
import { targetKey } from '@/lib/payments/target'
import { labelAmount } from '@/system/money/tip'
import { useProfile } from '@/hooks/profile/useProfile'
import { dockAddMoney, type DockAddMoney } from '@/lib/pocket/addMoneyWay'
import { devicePressOf, KIND_WAIT_MS } from './practicePress'
import { earlierWords } from './earlierWords'
import { useDayLimit } from './dayLimit'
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
  refusalWords,
  type ReadRefusal,
} from './refusalWords'
import { LiveBoundary } from './LiveBoundary'
import {
  paidLines,
  pendingForChoice,
  type RecentOutcome,
} from './pendingElsewhere'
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

/** What the money layer says for the tip bar, once its code has loaded. */
export type LiveTipValue = {
  tip: TipController
  balance: BalanceView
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
   * account, which no wallet can fund, or only practice money); null until
   * the account kind is known. Absent: an account a wallet funds.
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
  /** The words for this reader's earlier tips still being checked. */
  earlier?: (count: number) => ReactNode
  /**
   * What a screen reader hears while a tip for the present choice (the
   * same line or article, the same amount) has no outcome yet: made on
   * another device, or here before a reload. Null when there is none. The
   * button then reads as that tip being checked and takes no press: the
   * server would refuse it (`TAB_TIP_PENDING`). The amounts stay.
   */
  earlierChecking?: string | null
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

const PAUSE = {
  before: PRICE_PAUSE_WORDS,
  atPress: PRICE_PAUSE_AT_PRESS,
  // Beside the bar's balance figure, drawn at the remembered price.
  figure: PRICE_PAUSE_FIGURE,
}

const WORDS: LiveTipValue['words'] = {
  closing: 'Your balance is closing',
  'settlement-off': 'Tipping is paused',
  cap: 'Above your limit for one tip',
  daily: 'You have reached today’s tipping limit',
}

export type LiveTipProps = {
  article: IslandArticle
  passage: ChosenLine | null
  /** Each new reading, and null when this unmounts. */
  onLive: (live: LiveTipValue | null) => void
}

const short = (amount: Money): Money => ({
  ...amount,
  display: formatMoney(amount.cents, { short: true }),
})

/**
 * The tip bar's money layer: `useTip` and `useBalance` for the article or
 * the chosen line, reported to the bar, which draws everything. This is the
 * only part of the bar that imports the layer's runtime, so it loads after
 * the page (`liveTipLoader.ts`), never in the first load; the bar draws
 * from the server's first paint until it reports.
 * The same profile read gates the writer's passage totals.
 */
export function LiveTip({ article, passage, onLive }: LiveTipProps) {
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
  const meta = useMemo<TipMeta>(
    () => ({
      articleTitle: article.title,
      writerName: article.writer.name,
      href: article.href,
      // The only writer the browser will sign this tip to.
      ...(article.writer.payTo ? { payTo: article.writer.payTo } : {}),
    }),
    [article.title, article.writer.name, article.href, article.writer.payTo]
  )
  // One control id per target, kept across a remount of this code (after a
  // throw and Try again), so a tip on its way keeps its phase.
  const tip = useDayLimit(useTip(target, meta, `read:${targetKey(target)}`))
  const outcome =
    tip.state.phase === 'failed' ? tipOutcome(tip.state.code) : null
  // The reader's tips on this article: an optional read. Not known (not answered,
  // or failed) holds nothing back: the server refuses a repeat itself.
  const [recent, setRecent] = useState<readonly RecentOutcome[]>()
  const recentUnread = useCallback(() => setRecent(undefined), [])
  const ownRequest =
    'requestId' in tip.state ? (tip.state.requestId ?? null) : null
  const earlierChecking =
    pendingForChoice(
      recent,
      {
        articleId: article.id,
        line: target.kind === 'passage' ? target.passage : null,
        amountCents: tip.amount?.cents ?? null,
      },
      ownRequest
    ) !== null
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
  useEffect(() => {
    const addMoney = dockAddMoney(balance, passkey)
    onLive({
      tip,
      balance,
      short,
      outcome,
      refusal:
        tip.state.phase === 'failed' && outcome === 'refused'
          ? refusalWords(tip.state.code, {
              amount: labelAmount(short(tip.state.amount)),
              writer: article.writer.firstName,
              canAdd: addMoney === 'add',
              canSetUp: passkey === false,
            })
          : null,
      keyHold: shownHold,
      keyCause,
      pause: PAUSE,
      words: WORDS,
      addMoney,
      earlier: earlierWords,
      earlierChecking: earlierChecking ? EARLIER_CHECKING : null,
      tippedLines,
      sent: (amount, writer) => sentWords(short(amount), writer),
      ways: heldWays,
      setUp: setUpOf(balance.deviceKind),
      devicePress: devicePressOf(balance, passkey, kindLate),
    })
  }, [
    tip,
    balance,
    outcome,
    shownHold,
    keyCause,
    passkey,
    kindLate,
    onLive,
    article.writer.firstName,
    earlierChecking,
    tippedLines,
  ])
  useEffect(() => () => onLive(null), [onLive])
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
