import { Button } from '@/system/components/Button'
import { TipIcon } from '@/system/icons'
import { TIP_FINAL_REFUSAL_SHORT } from '@/system/money/tip'
import { sheetFor } from '@/shell/sheetRegistry'
import { declaredSheet } from '@/shell/sheets'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import type { DockAddMoney, DockRefill } from '@/lib/pocket/addMoneyWay'
import { REFILL_LABEL } from '@/lib/pocket/practiceRefill'
import type { BalanceView, Money } from '@/hooks/read/payments'
import { amountWithin } from './amountWithin'
import type { ChosenLine } from './LineEngine'
import type { LiveTipValue } from './LiveTip'
import { OffRow, type OffRowProps } from './OffRow'
import type { IslandArticle } from './readModel'
import type { ReadRefusal } from './refusalWords'
import { NO_KEY_TIP_SHEET, type NoKeyTipProps } from './noKeyTip'

/**
 * What the tip bar offers a reader whose balance cannot pay here yet: the
 * set-up of this device, money to add, or a line that is true for their
 * account. All of it follows an answer of the money layer, so it loads with
 * that code (`LiveTip`), never with the page.
 */

/** The Pocket's quick-tips sheet (shell/sheets/pocket.ts): set up or
 * renew quick tips on this device, `{ need, verb }`. */
const QUICK_TIPS_SHEET = 'quick-tips'

/** The Pocket's add-money sheet (`ADD_MONEY_SHEET`), with the tip it is
 * for; the balance until the Pocket has registered it. */
function openAddMoney(need: Money | null) {
  // Registered or declared lazily (shell/sheets/pocket.ts): either opens.
  if (sheetFor('add-money') || declaredSheet('add-money'))
    sheetStack.open('add-money', need ? { need } : {})
  else sheetStack.open('pocket')
}

function openQuickTips(amount: Money | null, verb: string | undefined) {
  sheetStack.open(QUICK_TIPS_SHEET, {
    ...(amount ? { need: amount } : {}),
    verb,
  })
}

/** After a refusal's one way on was pressed. */
function followWay(way: ReadRefusal['way'] | undefined, need: Money | null) {
  if (way === 'add-money') openAddMoney(need)
  else if (way) sheetStack.open(QUICK_TIPS_SHEET, {})
}

/** Why tipping is off here for now: a refusal no retry can change, or the
 * price pause, met at a press or standing. Null while it is on. */
function offSaid(
  stopped: boolean,
  pauseMet: boolean,
  paused: boolean,
  /** The bar shows a balance figure, drawn while the pause holds at the last
   * price this device accepted: said in Balance's words. */
  figure: boolean,
  words: LiveTipValue['pause']
): string | null {
  if (stopped) return TIP_FINAL_REFUSAL_SHORT
  const said = pauseMet ? words?.atPress : paused ? words?.before : null
  return said && figure ? `${said} ${words!.figure}` : (said ?? null)
}

const offRow = (props: OffRowProps) => <OffRow {...props} />

/** The choices for a browser that cannot hold a protected key. */
function openNoKeyChoices(
  article: IslandArticle,
  passage: ChosenLine | null,
  /** As the button states it. */
  amount: Money | null,
  balance: BalanceView | null,
  cause: NoKeyTipProps['cause']
) {
  // A balance above $0, or one whose figure is not read: the balance words
  // ("Your balance stays as it is"); a $0 balance: add money.
  const available = balance?.available?.cents ?? null
  const props: NoKeyTipProps = {
    amount,
    writerName: article.writer.name,
    writerFirstName: article.writer.firstName,
    line: passage?.text ?? null,
    articleHref: article.href,
    anchor: passage?.anchor ?? null,
    funded: available === null || available > 0,
    cause,
  }
  sheetStack.open(NO_KEY_TIP_SHEET, props)
}

/** The way on where a first tip's own steps did not load (the writer page):
 * the article has them, with the same tip button. */
const onArticle = (at: string) => (
  <Button variant="primary" block href={at}>
    Open the article to tip
  </Button>
)

const offersRefill = (way: DockAddMoney | undefined): way is DockRefill =>
  !!way && typeof way == 'object' && 'refill' in way

/**
 * Practice money again (`DockRefill`). One button for the offer and the ask:
 * busy while it asks, still in the tab order, and a second press sends
 * nothing. Any answer that is not the money itself is one line in the
 * button's place; the line can take focus, so focus that was on the button
 * goes to it (`watchFocusSlot`), and from it to the button that comes next:
 * this one again where a press may ask again, or the tip button once the
 * balance covers the tip.
 */
function refillSlot({ state, line, onPress }: DockRefill['refill']) {
  if (state === 'offer' || state === 'asking')
    return (
      <Button
        className="qt-read__refill"
        variant="primary"
        block
        loading={state === 'asking'}
        onClick={onPress}
      >
        {REFILL_LABEL}
      </Button>
    )
  return (
    <p
      className="qt-read__dock-line"
      role="status"
      tabIndex={-1}
      data-focus-main=""
      data-refill={state}
    >
      {line}
    </p>
  )
}

/**
 * A balance, and this device is not set up to tip from it: one press, never
 * a control that cannot be pressed. A passkey account's practice money that
 * covers it sends it, under the usual words, through this phone's key step;
 * else that account sees its line here (`way`), never the wallet's set-up,
 * or, where the server offers it, gets practice money again in that place
 * (`addMoney`): the press brings this phone its key too, so a browser that
 * cannot hold one is not offered it.
 * Else it leads to the set-up, or, on a browser that cannot hold a protected
 * key (`cannot`), to the choices (the line's address, Keep reading): a
 * set-up cannot finish there. Neither sends. A press while the check runs
 * waits for its answer (`waiting`), so it never goes to a set-up that cannot
 * finish; the words change only when the answer is "no".
 */
function device({
  label,
  amount,
  way,
  addMoney,
  cannot,
  at,
  waiting,
  setUp,
  onPress,
}: {
  label: string
  /** As the button states it. */
  amount: string | undefined
  way: true | string | null | undefined | false
  addMoney: DockAddMoney | undefined
  cannot: boolean
  /** Where this phone's key step runs, when not here. */
  at: string | undefined
  waiting: boolean
  setUp: string | undefined
  onPress: (opener: Element) => void
}) {
  // While the account's kind is not known (''), an empty line, as the
  // add-money line does: no set-up that a passkey account may not have, and
  // the control's box keeps its height.
  if (typeof way == 'string')
    return way && !cannot && offersRefill(addMoney) ? (
      refillSlot(addMoney.refill)
    ) : (
      // It can take focus from a press that went by itself, as in `funds`.
      <p
        className="qt-read__dock-line"
        aria-busy={!way}
        {...(way ? { tabIndex: -1, 'data-focus-main': '' } : null)}
      >
        {way}
      </p>
    )
  if (way && at && !cannot) return onArticle(at)
  const words = cannot || way ? label : (setUp ?? 'Set up to tip')
  return (
    <Button
      variant="primary"
      icon={TipIcon}
      block
      loading={waiting}
      // Its press sends the tip: it takes none where another control stood a
      // moment ago (TipBar's `waits`).
      data-tips={way === true ? '' : undefined}
      {...warmSheet(QUICK_TIPS_SHEET)}
      onClick={(event) => onPress(event.currentTarget)}
    >
      {amount ? `${words} ${amount}` : words}
    </Button>
  )
}

/** Not enough balance, before any press: a way forward, with the need. */
function funds({
  need,
  amount,
  addMoney = 'add',
  gift,
  at,
  onGift,
}: {
  need: Money | null
  /** The need, as the button states it. */
  amount: string | undefined
  /** Absent: an account a wallet funds. */
  addMoney: DockAddMoney | undefined
  /** Practice money from a first tip left opening (a reload): it may still
   * land, or its grant was never asked for. */
  gift: 'unasked' | 'on-way' | null
  /** Where that grant is asked for, when not here. */
  at: string | undefined
  onGift: (opener: Element) => void
}) {
  if (gift === 'unasked')
    // The account a reload left without its grant: this press asks for it
    // and tips, signed in, with no passkey.
    return (
      <Button
        variant="primary"
        icon={TipIcon}
        block
        // A tip button too (TipBar's `waits`).
        data-tips=""
        onClick={(event) => onGift(event.currentTarget)}
      >
        {amount ? `Tip ${amount}` : 'Tip'}
      </Button>
    )
  if (at && document.documentElement.hasAttribute('data-gift-unasked'))
    return onArticle(at)
  // No "Add money" while it may land.
  if (gift)
    return (
      <p className="qt-read__dock-line">Your practice money is on its way.</p>
    )
  if (addMoney === 'add')
    return (
      <Button
        variant="primary"
        icon={TipIcon}
        block
        onClick={() => openAddMoney(need)}
      >
        {amount ? `Add money to tip ${amount}` : 'Add money'}
      </Button>
    )
  if (offersRefill(addMoney)) return refillSlot(addMoney.refill)
  // An account that cannot add money: no way to add money that would lead
  // nowhere, one line that is true for it. While the account kind is not
  // known, an empty line: nothing that may turn into another control, and
  // the control's box keeps its height. The line can take focus from a
  // press that went by itself (an offer of practice money that ended).
  return (
    <p
      className="qt-read__dock-line"
      aria-busy={!addMoney}
      {...(addMoney ? { tabIndex: -1, 'data-focus-main': '' } : null)}
    >
      {addMoney?.line}
    </p>
  )
}

export const heldWays = {
  amountWithin,
  offSaid,
  offRow,
  openAddMoney,
  openQuickTips,
  openNoKeyChoices,
  followWay,
  device,
  funds,
}
