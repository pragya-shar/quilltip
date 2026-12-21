import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { sheetStack } from '../../../shell/sheetStack'
import { SheetHost } from '../../../shell/SheetHost'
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
import { useSayThanks, useThanks } from '../../../hooks/payments/useThanks'
import { useSupporterNumber } from '../../../hooks/payments/useSupporterNumber'
import { paymentsStore } from '../../../lib/payments/store'
import { tipCounts } from '../../../lib/payments/tipCounts'
import type {
  ActivityItem,
  ActivityView,
  BalanceView,
  EarningsView,
  Money,
} from '../../../lib/pocket/types'
import type { RefillAsk } from '../../../lib/pocket/practiceRefill'
import { practiceAgainSession, practiceView } from './practiceSessions'
import {
  SCENARIOS,
  elsewhereTip,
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
import { ArticleStandIn } from './ArticleStandIn'
import { ElsewherePage } from './ElsewherePage'
import { TodayStandIn } from './TodayStandIn'
import { withdrawalFixture } from './withdrawal'
import { chainView } from './closingSessions'
import { holdReceipts } from './convex-react'

// The balance inside the real application shell, on the money layer's own
// fake scenarios (./scenarios), with no backend: what
// e2e/pocket.spec.ts drives. The address picks the money:
//   ?scenario=  one of SCENARIOS (default ready)
//   ?role=      both (default), reader, writer
//   ?auth=      signed-in (default), signed-out, loading
//   ?withdraw=  a withdrawal state or transition (./withdrawal)
//   ?act=       add, add-fail: a stand-in money act. The Add money sheet
//               uses the emulated wallet and network.
//   ?paged      lists come in pages of two ("Show more")
//   ?earnings=, ?earnings-later=  loading or unavailable, from the start
//               or after a first answer
//   ?writer-converted, ?unwired  see below
//   ?refill=    practice money again can be asked for (with ?passkey and
//               a practice scenario): `ok` (granted, and the balance shows
//               a whole gift added at once), `late` (granted, on its way until
//               `landRefill()`), `slow` (no answer until `answerRefill()`),
//               `none` (no answer came), or a code of `practice.grantDaily`
//               (PRACTICE_TODAY_USED, ...). `refillAsks` counts the asks.
//               `?giftCents=` is the gift's size, when the server says it.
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
//               holds the tap until `answerThanks()`. `thankNow(id)`: the
//               writer of a tip sent thanks it now.
//               ./convex-react answers for the server.
//   ?receipt=held  a receipt's own read of its thanks has no answer until
//               `answerThanksRead()`; the lists' reads have theirs
//   ?hold=reader  the tips sent stay loading until `answerReader()`
//   ?tips       Today's row for the tips a writer has not seen, at /
//   ?open=      a declared sheet to open on load (withdraw, add-money), as a
//               later caller might, whatever the balance offers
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
const actKind = params.get('act')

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

const NOW = Date.now()
// `?writer-converted`: the money layer marks the writer's figures as
// converted at today's price: two decimals and the flag; the figure adds
// the approximate mark.
const base = scenario(name, NOW, role)
// `?writer=`: as the server names a tip's writer (convex/activity.ts).
const writerName = params.get('writer') ?? 'Wen Hsu'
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
holdReceipts(
  [...base.reader.items, ...base.writer.items].map((item) => ({
    id: item.id,
    role: item.role,
    writerName: item.role === 'reader' ? writerName || null : 'Theo Lund',
    counted: tipCounts(item),
  }))
)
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
function useEarningsState(view: EarningsView): EarningsView {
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
// once `landRefill()` is called.
const refill = params.get('refill')
const giftCents = Number(params.get('giftCents')) || null
let refilled: 'no' | 'waiting' | 'landed' = 'no'
const refillListeners = new Set<() => void>()
const setRefilled = (next: typeof refilled) => {
  refilled = next
  refillListeners.forEach((listener) => listener())
}
const subscribeRefill = (listener: () => void) => {
  refillListeners.add(listener)
  return () => void refillListeners.delete(listener)
}
let answerHeldRefill: (() => void) | null = null
const refillAsk: RefillAsk = async () => {
  ;(window as unknown as { refillAsks: number }).refillAsks += 1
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
  refillAsks: 0,
  answerRefill: () => answerHeldRefill?.(),
  landRefill: () => setRefilled('landed'),
})
const withPractice = (
  balance: BalanceView,
  over: Partial<NonNullable<BalanceView['practice']>>
): BalanceView =>
  balance.practice
    ? { ...balance, practice: { ...balance.practice, ...over } }
    : balance
const refillBalances = {
  no: withPractice(views.balance, giftCents ? { giftCents } : {}),
  waiting: withPractice(views.balance, {
    grantWaiting: true,
    ...(giftCents ? { giftCents } : {}),
  }),
  landed: withPractice(
    practiceView(practiceAgainSession(NOW, name === 'practice-spent'), NOW),
    giftCents ? { giftCents } : {}
  ),
}
function useFixtureBalance() {
  const chain = useSyncExternalStore(subscribeChain, readingNow)
  const again = useSyncExternalStore(subscribeRefill, () => refilled)
  if (startsOpen) return chainView(chain, NOW) ?? afterClosing.none
  if (refill) return refillBalances[again]
  if (!followsChain || chain.status === 'closing') return views.balance
  return afterClosing[chain.status]
}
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
  usePasskeyAccount: () =>
    params.get('passkey') === 'loading' ? null : params.has('passkey'),
  ...(refill ? { usePracticeAsk: () => refillAsk } : {}),
  // The real hooks, over ./convex-react.
  useSupporterNumber,
  useThanks,
  useSayThanks,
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
const useFakeBalance = () => reading

const pages: Record<string, () => React.ReactNode> = {
  '/': () => <TodayStandIn />,
  '/article': () => <ArticleStandIn />,
  '/pocket': () => <PocketRoute />,
  '/elsewhere': () => <ElsewherePage onSend={sendElsewhere} />,
}
const Page = pages[location.pathname] ?? pages['/']!

createRoot(document.getElementById('root')!).render(
  <BalanceSourceContext.Provider value={useFakeBalance}>
    <AddMoneyServicesProvider services={emulatedServices}>
      <PocketSourceContext.Provider value={source}>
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
      </PocketSourceContext.Provider>
    </AddMoneyServicesProvider>
  </BalanceSourceContext.Provider>
)

// `?open=`: a declared sheet opened directly, after the page has rendered.
const openOnLoad = params.get('open')
if (openOnLoad)
  window.setTimeout(
    () =>
      sheetStack.open(
        openOnLoad,
        params.has('open-start') ? { start: true } : undefined
      ),
    300
  )
