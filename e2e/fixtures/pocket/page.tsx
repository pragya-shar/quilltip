import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { sheetStack } from '../../../shell/sheetStack'
import { SheetHost } from '../../../shell/SheetHost'
import { declaredSheet } from '../../../shell/sheets'
import {
  BalanceSourceContext,
  type BalanceReading,
} from '../../../shell/balance'
import PocketRoute from '../../../app/(app)/(signed-in)/pocket/page'
import {
  PocketSourceContext,
  type MoneyAct,
  type MoneyActPhase,
  type PocketSource,
} from '../../../lib/pocket/source'
import { useBalance } from '../../../hooks/payments/useBalance'
import { useSayThanks, useThanks } from '../../../hooks/payments/useThanks'
import { useSupporterNumber } from '../../../hooks/payments/useSupporterNumber'
import { money } from '../../../lib/payments/money'
import { paymentsStore } from '../../../lib/payments/store'
import { paymentsActions } from '../../../lib/payments/storeActions'
import { tipCounts } from '../../../lib/payments/tipCounts'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
  EarningsView,
  Money,
} from '../../../lib/pocket/types'
import type { OtherKeys } from '../../../lib/payments/types'
import type { RefillAsk } from '../../../lib/pocket/practiceRefill'
import type { StopKeys } from '../../../lib/pocket/stopOthers'
import { setUpNewKey, withNewKey } from '../newKey'
import {
  newPhoneView,
  practiceAgainSession,
  practiceView,
} from './practiceSessions'
import {
  SCENARIOS,
  elsewhereTip,
  liveTip,
  notSentTip,
  oneTip,
  exactCents,
  scenario,
  tokenAmount,
  type Role,
  type Scenario,
} from './scenarios'
import { AddMoneyServicesProvider } from '../../../components/pocket/money/services'
import {
  emulatedServices,
  readingNow,
  subscribe as subscribeChain,
} from '../add-money/emulated'
import { SignInState } from '../signInState'
import { ArticleStandIn } from './ArticleStandIn'
import { ElsewherePage } from './ElsewherePage'
import { TodayStandIn } from './TodayStandIn'
import { withdrawalFixture } from './withdrawal'
import { chainView } from './closingSessions'
import { accountOpeningFixture, withNoBalance } from './accountOpening'
import { useSentStart } from '@/lib/pocket/sentStart'
import { useAddedDeposit } from '@/lib/pocket/addedDeposit'
import { holdReceipts } from './convex-react'
import {
  readsAnew,
  useTippedWords,
  useWordsPlace,
  wordsReceipts,
} from './tippedWords'
import { moneyMoves, movesWent } from './moves'
import { passkeysFixture } from '../you/passkeys'
import { PasskeysSourceContext } from '../../../components/you/passkeys/source'
import { FIRST_PAGE, sentTips, thankedTips, tipAnswers } from '../sentTips'

// The balance inside the real application shell, on the money layer's own
// fake scenarios (./scenarios), with no backend: what
// e2e/pocket.spec.ts drives. The address picks the money:
//   ?scenario=  one of SCENARIOS (default ready)
//   ?role=      both (default), reader, writer
//   ?auth=      signed-in (default), signed-out, loading
//   ?cents=     one tip of this many cents on each side, arrived, and
//               earnings of its share
//   ?first=article|two  with ?scenario=first-tip: on the whole article,
//                       or two tips on their way
//   ?on-its-way= earnings of this many cents that have not arrived
//   ?paid=      earnings of this many cents that were paid out already
//   ?withdraw=  a withdrawal state or transition (./withdrawal)
//   ?ready=     with ?withdraw=long: the amount ready, in base units
//   ?act=       add, add-fail: a stand-in money act. The Add money sheet
//               uses the emulated wallet and network.
//   ?paged      lists come in pages of two ("Show more")
//   ?earnings=, ?earnings-later=  loading or unavailable, from the start
//               or after a first answer
//   ?earlier=   the writer's articles pay a wallet they changed from
//               (EARLIER_WALLET): old (every article), mixed (some pay the
//               verified wallet too), partial (not every article read,
//               none of those read on an earlier wallet), partial-old (not
//               every article read, one of those read on EARLIER_WALLET)
//   ?writer-converted, ?unwired  see below
//   ?refill=    the server offers practice money again (with ?passkey and
//               a practice scenario), and answers a press: `ok` (granted,
//               and the balance shows a whole gift added at once), `late`
//               (granted, on its way until `landRefill()`), `slow` (no
//               answer until `answerRefill()`), `none` (no answer came), or
//               a code of `practice.grantDaily` (PRACTICE_TODAY_USED, ...).
//               `refillAsks` holds the offer each ask was for; `setOffer()`
//               is the server's next offer (null: none). Absent: the ask is
//               there and the server offers none, as for most readers.
//   ?account=   a passkey account that did not open, or never had its first
//               gift, with its own switches (./accountOpening)
//   ?new-key    with ?refill=: this phone holds no practice key, so the
//               offer comes with a new one and the press may open the
//               passkey's prompt first (../newKey, with its own switches).
//               The balance is then the app's own reading of its money store.
//   ?others=    other devices (keys 3 and 5) can tip from the balance too,
//               and a press that turns them off is answered so: `ok`,
//               `slow` (no answer until `answerStop()`), `none` (no answer
//               came), `refused` (key 5 is not turned off). `stopAsks` holds
//               the keys each press named; `setOthers()` is the next list
//               the balance shows (null: not read yet).
//   ?page=fails the balance's own code does not load (./pageChunk)
//   ?passkey    the account is a passkey account (no wallet can fund it);
//               ?passkey=loading: the account kind has not answered yet;
//               ?passkey=linked: a passkey account with a classic wallet
//               linked (./withdrawal)
//   ?writer=    the name of the writer of every tip sent (Wen Hsu); empty:
//               a writer whose account is gone
//   ?supporter= the reader's supporter number (./convex-react)
//   ?thanks=    none (default: nothing is thanked yet, a tap says it),
//               said (every tip that counts is thanked), loading, held
//               (said, once `answerThanksRead()` is called), error (the
//               read failed), or a refusal of the tap: fail, or a code of
//               `thanks.say`. `thanksSaid` is what was sent; ?thanks=slow
//               holds the tap until `answerThanks()`, and slow-fail fails
//               it then. `thankNow(id)`: the writer of a tip sent thanks
//               it now.
//               ./convex-react answers for the server.
//   ?receipt=held  a receipt's own read of its thanks has no answer until
//               `answerThanksRead()`; the lists' reads have theirs
//   ?hold=reader  the tips sent stay loading until `answerReader()`
//   ?tips       Today's row for the tips a writer has not seen, at /
//   ?open=      a declared sheet to open on load (withdraw, add-money), as a
//               later caller might, whatever the balance offers
//   ?late-sheet=  a declared sheet whose code has no answer until
//               `answerSheet()`, as on a slow connection
//   ?closing    with a closing scenario: the balance follows the emulated
//               chain (../add-money/emulated, which starts closing too), so
//               a withdrawal or a deposit that ends it shows without a
//               reload
//   ?start      the balance is the emulated chain's own, open or closing
//               (./closingSessions `chainView`; `?balance=`, `?gift=` set
//               it), so a withdrawal started in the sheet shows its day
//               without a reload
//   ?open-start with ?open=balance-withdraw: the sheet at its first step,
//               the start of the withdrawal
//   ?waiting-tip  the reader's tip that is sending was kept unsent (an
//               account switch): a $1 tip that goes only on their press;
//               `window.__sends()` lists the tips a press asked to send
//   ?not-sent   a $1 tip that was under way when its page was left, and was
//               not sent: told in this list alone, once
//   ?no-record  the reader's tips that arrived have no public record yet
//   ?live-tip   one tip in the server's list that `moveLiveTip()` moves
//               between arrived and sent while the page is open
//   ?moves=     money in and out besides tips (./moves): `few` (practice
//               money and two withdrawals), `own` (a wallet's balance filled
//               and withdrawn to zero), `unlisted` (money came in that no
//               record lists), `only-unlisted` (the same with no rows),
//               `many` (as long and as many as
//               the server lists, with older ones left out), `newer` (a
//               newer server: a kind and an asset this page has no words
//               for), `none` (a server that lists them, for a person who has
//               none). Absent: no answer about them.
//   ?went=      with ?moves=: where the earnings went (./moves,
//               `movesWent`). By default to the kind of account of now.
//   ?sent=, ?thanked=, ?ask=  many tips sent, a first page of them, and which
//               were thanked (../sentTips)
//   ?words=     the words the newest tip to the person was for; past 160
//               characters the row's are shortened, as the server does
//   ?tipped=    the writer's tips by the words they were for (./tippedWords);
//               ?open=tipped-words opens their sheet, and ?of= names the one
//               article it is opened for
//   ?saved-tip  the reader's first tip is saved, not sent, as the server says
//               it (shell/savedTip.ts), until `endSavedTip()`
// Tips "sent elsewhere" (/elsewhere) are kept in localStorage as the
// fixture's server, so they survive a reload the way the server's do.

const params = new URLSearchParams(location.search)
const name = (
  SCENARIOS.includes(params.get('scenario') as Scenario)
    ? params.get('scenario')
    : 'ready'
) as Scenario
const role = (params.get('role') ?? 'both') as Role
const auth = (params.get('auth') ?? 'signed-in') as BalanceReading['auth']
// As the root layout's pre-paint script does: a session token is held
// unless this visit is signed out (?held=no: signed out with no token).
if (auth !== 'signed-out' || params.get('held') === 'yes')
  document.documentElement.setAttribute('data-session', 'held')
// No deployment, so no session token: the store reads the pair from here.
const session = auth === 'signed-in' ? 'person1|session1' : null
paymentsStore.readSession = () => paymentsStore.setSession(session)
paymentsStore.set({ auth, session })
// The tips a press on a receipt's Send asked to send, in order.
declare global {
  interface Window {
    __sends: () => string[]
  }
}
const sends: string[] = []
const sendWaiting = paymentsActions.sendWaiting
paymentsActions.sendWaiting = (requestId) => {
  sends.push(requestId)
  sendWaiting(requestId)
}
window.__sends = () => [...sends]
const actKind = params.get('act')
const lateSheet = declaredSheet(params.get('late-sheet') ?? '')
if (lateSheet) {
  const { load } = lateSheet
  const answered = new Promise<void>((resolve) => {
    Object.assign(window, { answerSheet: resolve })
  })
  lateSheet.load = () => answered.then(load)
}

const SERVER_KEY = 'pocket-fixture:server'
const readServer = (): string => localStorage.getItem(SERVER_KEY) ?? '[]'
const subscribeServer = (onChange: () => void) => {
  window.addEventListener('storage', onChange)
  window.addEventListener('pocket-fixture:server', onChange)
  return () => {
    window.removeEventListener('storage', onChange)
    window.removeEventListener('pocket-fixture:server', onChange)
  }
}
export function sendElsewhere() {
  const rows = JSON.parse(readServer()) as ActivityItem[]
  if (!rows.some((row) => row.requestId === 'request-elsewhere'))
    rows.push(elsewhereTip(Date.now()))
  localStorage.setItem(SERVER_KEY, JSON.stringify(rows))
  window.dispatchEvent(new Event('pocket-fixture:server'))
}

// `?live-tip`: one tip of the reader's in the server's list, arrived at
// first; `moveLiveTip('sent' | 'on-chain')` changes it while the list is
// open, as the live read answers anew when the row changes.
const LIVE_AT = Date.now()
function moveLiveTip(status: 'on-chain' | 'sent') {
  localStorage.setItem(SERVER_KEY, JSON.stringify([liveTip(LIVE_AT, status)]))
  window.dispatchEvent(new Event('pocket-fixture:server'))
}
if (params.has('live-tip')) {
  moveLiveTip('on-chain')
  Object.assign(window, { moveLiveTip })
}

// `?saved-tip`: said by the server once the page is there, as live.
if (params.has('saved-tip'))
  void import('../../../shell/savedTip').then(({ hearSavedTip }) => {
    const tip = {
      requestId: 'saved-1',
      state: 'saved' as const,
      articleId: 'article-saved',
      path: '/wen/the-ledger',
      title: 'The ledger my grandmother kept',
      writer: 'Wen Hsu',
      amountCents: 100,
      endsAt: Date.now() + 6 * 24 * 3600_000,
      reader: 'person1',
      here: true,
    }
    hearSavedTip(tip)
    Object.assign(window, {
      endSavedTip: () =>
        hearSavedTip({ ...tip, state: 'sent', sentAt: Date.now() }),
    })
  })

const NOW = Date.now()
// `?writer-converted`: the money layer marks the writer's figures as
// converted at today's price: two decimals and the flag; the figure adds
// the approximate mark.
const cents = Number(params.get('cents'))
const base = cents
  ? oneTip(scenario(name, NOW, role), cents)
  : scenario(name, NOW, role)
// `?writer=`: as the server names a tip's writer (convex/activity.ts).
// `?credit=library` (with `&author=`) or `sample`: the tips sent are on texts
// that Quilltip put up itself, as the server lists those: Quilltip is paid.
const creditKind = params.get('credit')
const writerName = creditKind ? 'Quilltip' : (params.get('writer') ?? 'Wen Hsu')
if (creditKind)
  base.reader = {
    ...base.reader,
    items: base.reader.items.map((item) =>
      item.status === 'sending'
        ? item
        : {
            ...item,
            counterparty: { name: writerName, username: null },
            credit:
              creditKind === 'library'
                ? {
                    kind: 'library' as const,
                    author: params.get('author') ?? 'Joseph Conrad',
                  }
                : { kind: 'sample' as const },
          }
    ),
  }
if (params.has('writer'))
  base.reader = {
    ...base.reader,
    items: base.reader.items.map((item) => ({
      ...item,
      counterparty: writerName
        ? { ...item.counterparty, name: writerName }
        : { name: 'Writer', username: null },
    })),
  }
// `?first=article|two`: the first tip is on the whole article, or a second
// one is on its way too.
const firstTip = params.get('first')
if (firstTip) {
  const items = base.writer.items.filter((item) => item.status === 'sent')
  base.writer = {
    ...base.writer,
    items:
      firstTip === 'two'
        ? [...items, { ...items[0]!, id: 'writer-first-2' }]
        : items.map((item) => ({ ...item, passage: null })),
  }
  if (firstTip === 'two' && base.earnings.counts)
    base.earnings = {
      ...base.earnings,
      counts: { ...base.earnings.counts, pending: 2 },
    }
}
if (params.has('on-its-way') && base.earnings.status === 'ready')
  base.earnings = {
    ...base.earnings,
    pending: money(Number(params.get('on-its-way'))),
  }
if (params.has('paid') && base.earnings.status === 'ready')
  base.earnings = {
    ...base.earnings,
    collected: money(Number(params.get('paid'))),
  }
// `?waiting-tip`: see above. Its receipt offers Send.
if (params.has('waiting-tip'))
  base.reader = {
    ...base.reader,
    items: base.reader.items.map((item) =>
      item.status === 'sending'
        ? {
            ...item,
            waiting: true as const,
            requestId: item.requestId ?? 'request-waiting',
            amount: money(100),
          }
        : item
    ),
  }
// `?not-sent`: see above.
if (params.has('not-sent'))
  base.reader = {
    ...base.reader,
    items: [notSentTip(NOW), ...base.reader.items],
  }
const words = params.get('words')
if (words)
  base.writer = {
    ...base.writer,
    items: base.writer.items.map((item, index) =>
      index === 0
        ? {
            ...item,
            passage: words.length > 160 ? `${words.slice(0, 159)}…` : words,
            ...(words.length > 160 ? { passageWhole: words } : {}),
          }
        : item
    ),
  }
// `?no-record`: the reader's tips that arrived have no transaction of their
// own, as the server sends them until the payment's own event is known.
if (params.has('no-record'))
  base.reader = {
    ...base.reader,
    items: base.reader.items.map((item) => ({ ...item, txHash: null })),
  }
// `?sent=`: the server holds them all and lists the first page.
const allSent = sentTips(params, NOW)
const thankedAt = thankedTips(params, NOW - 3600_000)
holdReceipts(
  [...(allSent ?? base.reader.items), ...base.writer.items].map((item) => ({
    id: item.id,
    role: item.role,
    writerName: item.role === 'reader' ? writerName || null : 'Theo Lund',
    counted: tipCounts(item),
    thankedAt: thankedAt.get(item.id),
  }))
)
holdReceipts(wordsReceipts)
if (allSent)
  base.reader = { ...base.reader, items: allSent.slice(0, FIRST_PAGE) }
const askTip = tipAnswers(params, allSent ?? [])
Object.assign(window, { thankedAt: Object.fromEntries(thankedAt) })
let readerHeld = params.get('hold') === 'reader'
const heldListeners = new Set<() => void>()
const subscribeHeld = (listener: () => void) => {
  heldListeners.add(listener)
  return () => void heldListeners.delete(listener)
}
Object.assign(window, {
  answerReader: () => {
    readerHeld = false
    heldListeners.forEach((listener) => listener())
  },
})
const LOADING_TIPS: ActivityView = {
  status: 'loading',
  items: [],
  canLoadMore: false,
  loadMore: () => {},
}
const approx = (figure: Money | null): Money | null =>
  figure && {
    cents: figure.cents,
    display: `$${(Math.floor(figure.cents + 1e-9) / 100).toFixed(2)}`,
    converted: true,
  }
const views =
  params.has('writer-converted') && base.earnings.status === 'ready'
    ? {
        ...base,
        earnings: {
          ...base.earnings,
          available: approx(base.earnings.available),
          pending: approx(base.earnings.pending),
          collected: approx(base.earnings.collected),
        },
      }
    : base

function useFakeAct(
  label: string,
  working: string,
  ok: string,
  fail: boolean
): MoneyAct {
  const [state, setState] = useState<MoneyActPhase>({ phase: 'idle' })
  useEffect(() => {
    if (state.phase !== 'working') return
    const id = window.setTimeout(
      () =>
        setState(
          fail
            ? {
                phase: 'failed',
                reason: 'That did not go through. Nothing was added.',
              }
            : { phase: 'done', result: ok }
        ),
      600
    )
    return () => window.clearTimeout(id)
  }, [state, fail, ok])
  return {
    label,
    state,
    start: () => setState({ phase: 'working', status: working }),
    reset: () => setState({ phase: 'idle' }),
  }
}

/**
 * `?paged`: each list comes from the server in pages of two. Pressing "Show
 * more" sets `loadingMore` (and `canLoadMore` false, as the money layer
 * does; never both true) until the next page arrives.
 */
function usePaged(view: ActivityView): ActivityView {
  const [shown, setShown] = useState(2)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!loading) return
    const id = window.setTimeout(() => {
      setShown((n) => n + 2)
      setLoading(false)
    }, 500)
    return () => window.clearTimeout(id)
  }, [loading])
  if (!params.has('paged') || view.status !== 'ready') return view
  return {
    ...view,
    items: view.items.slice(0, shown),
    canLoadMore: !loading && view.items.length > shown,
    loadingMore: loading,
    loadMore: () => setLoading(true),
  }
}

/**
 * `?earnings=loading|unavailable`: earnings in that state from the start.
 * `?earnings-later=loading|unavailable`: earnings answer first, then fall
 * into that state, as when figures reload or the server stops answering.
 */
export const EARLIER_WALLET =
  'GOLDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWXYZ'
const earlierWallets = {
  old: { earlier: EARLIER_WALLET, current: false, complete: true },
  mixed: { earlier: EARLIER_WALLET, current: true, complete: true },
  partial: { earlier: null, current: false, complete: false },
  'partial-old': { earlier: EARLIER_WALLET, current: false, complete: false },
} as const
const earlier = params.get('earlier') as keyof typeof earlierWallets | null

const moves = movesWent(
  moneyMoves(params.get('moves'), Date.now()),
  params.get('went') ??
    (params.get('passkey') === 'loading'
      ? 'unsaid'
      : params.has('passkey')
        ? 'passkey'
        : 'wallet')
)

function useEarningsState(given: EarningsView): EarningsView {
  const known =
    earlier && earlierWallets[earlier] && given.status === 'ready'
      ? { ...given, wallets: earlierWallets[earlier] }
      : given
  const view = moves ? { ...known, moves } : known
  const later = params.get('earnings-later')
  const [fallen, setFallen] = useState(false)
  useEffect(() => {
    if (!later) return
    const id = window.setTimeout(() => setFallen(true), 400)
    return () => window.clearTimeout(id)
  }, [later])
  const state = params.get('earnings') ?? (fallen ? later : null)
  if (state === 'loading' || state === 'unavailable')
    return {
      ...view,
      status: state,
      pending: null,
      available: null,
      collected: null,
      total: null,
      onHold: null,
      notPaid: null,
      counts: null,
      exact: null,
      isWriter: null,
    }
  return view
}

const withdrawals = withdrawalFixture(params, views.earnings, tokenAmount)
// Once the emulated chain ends the withdrawal: no balance, or an open one
// (a deposit cancelled it).
const followsChain = name.startsWith('closing') && params.has('closing')
const afterClosing = {
  none: scenario('none', NOW, 'reader').balance,
  open: scenario('ready', NOW, 'reader').balance,
}
const startsOpen = params.has('start')
// Practice money again (`?refill=`): the fixture's server. An ask is
// answered as the address says; a grant shows in the balance at once, or
// once `landRefill()` is called, and the server then offers none.
const refill = params.get('refill')
let refillFor: string | null = refill ? 'offer-1' : null
let refilled: 'no' | 'waiting' | 'landed' = 'no'
const refillListeners = new Set<() => void>()
const showRefill = () => {
  refillBalance = balanceAfterRefill()
  refillListeners.forEach((listener) => listener())
  newKey?.show()
}
const setRefilled = (next: typeof refilled) => {
  refilled = next
  refillFor = null
  showRefill()
}
const subscribeRefill = (listener: () => void) => {
  refillListeners.add(listener)
  return () => void refillListeners.delete(listener)
}
let answerHeldRefill: (() => void) | null = null
const refillAsks: string[] = []
const refillAsk: RefillAsk = async (asked) => {
  refillAsks.push(asked.refillFor)
  if (refill === 'slow')
    await new Promise<void>((resolve) => (answerHeldRefill = resolve))
  else await new Promise((resolve) => setTimeout(resolve, 150))
  if (refill === 'none') return { ok: false, code: null }
  if (refill === 'ok' || refill === 'slow') {
    setRefilled('landed')
    return { ok: true, ready: true }
  }
  if (refill === 'late') {
    setRefilled('waiting')
    return { ok: true, ready: false }
  }
  return { ok: false, code: refill }
}
Object.assign(window, {
  refillAsks,
  answerRefill: () => answerHeldRefill?.(),
  landRefill: () => setRefilled('landed'),
  setOffer: (next: string | null) => {
    refillFor = next
    showRefill()
  },
})
const withPractice = (
  balance: BalanceView,
  over: Partial<NonNullable<BalanceView['practice']>>
): BalanceView =>
  balance.practice
    ? { ...balance, practice: { ...balance.practice, ...over } }
    : balance
const spent = name === 'practice-spent'
const balanceAfterRefill = (signedInUntil: number | null = null) =>
  withPractice(
    refilled === 'landed'
      ? practiceView(practiceAgainSession(NOW, spent), NOW)
      : withNewKey
        ? newPhoneView(
            NOW,
            spent,
            refillFor ? { refillFor, signedInUntil } : null
          )
        : views.balance,
    {
      ...(refilled === 'waiting' ? { grantWaiting: true } : {}),
      ...(refillFor && !withNewKey ? { refillFor } : {}),
    }
  )
let refillBalance = balanceAfterRefill()
const newKey =
  refill && withNewKey
    ? setUpNewKey({
        reader: 'person1',
        figures: (signedInUntil) => ({
          balance: balanceAfterRefill(signedInUntil),
        }),
        give: (offer) => refillAsk({ refillFor: offer }),
      })
    : null
const practiceAsk = newKey ? newKey.asking(refillAsk) : refillAsk

// The reader's other devices (`?others=`): the fixture's server. What it
// stops leaves the list a moment later, after this browser read its keys
// again, as in the app.
const others = params.get('others')
const otherDevices = (keyIds: number[]): OtherKeys => ({
  readerAddress: 'CREADER',
  keyIds,
})
let otherKeys: OtherKeys | null = others ? otherDevices([3, 5]) : null
const othersListeners = new Set<() => void>()
const setOthers = (keyIds: number[] | null) => {
  otherKeys = keyIds && otherDevices(keyIds)
  othersListeners.forEach((listener) => listener())
}
const subscribeOthers = (listener: () => void) => {
  othersListeners.add(listener)
  return () => void othersListeners.delete(listener)
}
let answerHeldStop: (() => void) | null = null
let readAgain: ReturnType<typeof setTimeout>[] = []
const stopAsks: (readonly number[])[] = []
const stopKeys: StopKeys = async ({ keyIds }) => {
  stopAsks.push(keyIds)
  if (others === 'slow')
    await new Promise<void>((resolve) => (answerHeldStop = resolve))
  else await new Promise((resolve) => setTimeout(resolve, 150))
  if (others === 'none') return { stopped: [], why: 'no-answer' }
  const stopped =
    others === 'refused' ? keyIds.filter((id) => id !== 5) : keyIds
  const left = (otherKeys?.keyIds ?? []).filter((id) => !stopped.includes(id))
  readAgain = [
    setTimeout(() => setOthers(null), 100),
    setTimeout(() => setOthers(left), 200),
  ]
  return { stopped, why: others === 'refused' ? 'refused' : null }
}
Object.assign(window, {
  stopAsks,
  answerStop: () => answerHeldStop?.(),
  // From here the test alone says what the balance lists.
  setOthers: (keyIds: number[] | null) => {
    readAgain.forEach(clearTimeout)
    setOthers(keyIds)
  },
})
/** The balance with the other devices the server lists. */
function useWithOthers(balance: BalanceView): BalanceView {
  const keys = useSyncExternalStore(subscribeOthers, () => otherKeys)
  return useMemo(
    () => (keys ? { ...balance, otherKeys: keys } : balance),
    [balance, keys]
  )
}
function useFixtureMoney() {
  const chain = useSyncExternalStore(subscribeChain, readingNow)
  const again = useSyncExternalStore(subscribeRefill, () => refillBalance)
  if (startsOpen) return chainView(chain, NOW) ?? afterClosing.none
  if (refill) return again
  if (!followsChain || chain.status === 'closing') return views.balance
  return afterClosing[chain.status]
}
const opening = accountOpeningFixture(params, NOW)
const useMoney = newKey ? useBalance : (opening?.useBalance ?? useFixtureMoney)
// ?passkeys=<state> (../you/passkeys.ts): the account's passkeys. While a
// removal of one is open, the balance says that tipping is on hold.
let closed: BalanceView['backupClosed']
const closedListeners = new Set<() => void>()
const subscribeClosed = (l: () => void) => {
  closedListeners.add(l)
  return () => closedListeners.delete(l)
}
const passkeys = passkeysFixture(params.get('passkeys'), (summary) => {
  closed = summary.closedMode && {
    mode: summary.closedMode,
    cause: summary.state === 'closed_removal' ? 'removal' : 'outside',
  }
  closedListeners.forEach((l) => l())
})
function useWithClosed(balance: BalanceView): BalanceView {
  const now = useSyncExternalStore(subscribeClosed, () => closed)
  return useMemo(
    () => (now ? { ...balance, backupClosed: now } : balance),
    [balance, now]
  )
}
const useFixtureBalance = () => useWithClosed(useWithOthers(useMoney()))
const source: PocketSource = {
  useWired: () => !params.has('unwired'),
  format: { money: exactCents, token: tokenAmount },
  useBalance: useFixtureBalance,
  useEarnings: () => useEarningsState(withdrawals.useEarnings()),
  useActivity: (side) => {
    const server = useSyncExternalStore(subscribeServer, readServer)
    const base = side === 'reader' ? views.reader : views.writer
    const merged = useMemo(() => {
      if (side !== 'reader' || base.status !== 'ready') return base
      const extra = JSON.parse(server) as ActivityItem[]
      return { ...base, items: [...extra, ...base.items] }
    }, [base, server, side])
    const held = useSyncExternalStore(subscribeHeld, () => readerHeld)
    const paged = usePaged(merged)
    return side === 'reader' && held ? LOADING_TIPS : paged
  },
  useAskTip: () => askTip,
  useAddMoney: () => {
    const act = useFakeAct(
      'Add $10',
      'Adding $10',
      '$10 added to your balance',
      actKind === 'add-fail'
    )
    return actKind === 'add' || actKind === 'add-fail' ? act : null
  },
  useWithdraw: withdrawals.useWithdraw,
  claimServices: withdrawals.claimServices,
  usePasskeyAccount:
    opening?.usePasskeyAccount ??
    (() =>
      params.get('passkey') === 'loading' ? null : params.has('passkey')),
  usePracticeAsk: () => practiceAsk,
  useAskOpening: () => opening?.ask ?? null,
  useStopKeys: () => stopKeys,
  // The emulated reader's own note, as the live source reads the account's.
  useSentStart: (balance) =>
    useSentStart(
      useSyncExternalStore(subscribeChain, readingNow).userId,
      balance.status === 'closing'
    ),
  // The emulated reader's own note and the emulated index's receipt.
  useAddedDeposit: () =>
    useAddedDeposit(
      useSyncExternalStore(subscribeChain, readingNow).userId,
      emulatedServices.useDepositReceipt
    ),
  // The real hooks, over ./convex-react.
  useSupporterNumber,
  useThanks,
  useSayThanks,
  useTippedWords,
  useWordsPlace,
}

const reading: BalanceReading = {
  auth,
  available: views.balance.available,
  status:
    views.balance.status === 'ready' || views.balance.status === 'none'
      ? 'ready'
      : views.balance.status === 'loading'
        ? 'loading'
        : 'unavailable',
}
const useFakeBalance = (): BalanceReading => {
  const auth = withdrawals.useSignIn()
  return auth === 'signed-in'
    ? reading
    : { auth, available: null, status: 'unavailable' }
}

const pages: Record<string, () => React.ReactNode> = {
  '/': () => <TodayStandIn />,
  '/article': () => <ArticleStandIn />,
  '/pocket': () => <PocketRoute />,
  '/elsewhere': () => <ElsewherePage onSend={sendElsewhere} />,
}
const Page = pages[location.pathname] ?? pages['/']!

createRoot(document.getElementById('root')!).render(
  <BalanceSourceContext.Provider value={useFakeBalance}>
    <AddMoneyServicesProvider
      services={opening ? withNoBalance(emulatedServices) : emulatedServices}
    >
      <PasskeysSourceContext.Provider value={passkeys}>
        <PocketSourceContext.Provider value={source}>
          <SignInState reader={readsAnew ? 'writer' : undefined}>
            <AppShell
              beside={
                <>
                  <SheetHost />
                  <ToastRegion />
                </>
              }
            >
              <Page />
            </AppShell>
          </SignInState>
        </PocketSourceContext.Provider>
      </PasskeysSourceContext.Provider>
    </AddMoneyServicesProvider>
  </BalanceSourceContext.Provider>
)

// `?open=`: a declared sheet opened directly, after the page has rendered. On
// /pocket the balance comes with its own code, which declares some of the
// sheets, so this waits until the balance is there.
const openOnLoad = params.get('open')
const openSheet = () => {
  const waits =
    location.pathname === '/pocket' &&
    !document.querySelector('.qt-pocket-page__live')
  if (waits) window.setTimeout(openSheet, 50)
  else
    sheetStack.open(
      openOnLoad!,
      params.has('open-start')
        ? { start: true }
        : params.has('of')
          ? { articleId: params.get('of') }
          : undefined
    )
}
if (openOnLoad) window.setTimeout(openSheet, 300)
