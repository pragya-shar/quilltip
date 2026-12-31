// The money layer for the read suite: the layer's own types and fake
// (lib/payments/fake.ts) for every view, with the behaviour the suite
// checks on top: a tap sends once; "Sent" only after the fixture server
// accepted; a tip not yet answered is kept in an outbox and resent
// unchanged after a reload, and the server accepts a request id once; the
// connection is the browser's, and the control comes back with it (as the
// layer resets on `online`). The writer's page uses it too.
//
// `?pay=` picks a scenario (`device`: a balance, and this device not set up
// to tip from it). `needs-funds` and `no-price` are blocked before
// any press, as the layer answers (`blocked: 'balance' | 'price'`, no
// amount). `not-tippable` answers that the article is not registered.
import { useSyncExternalStore } from 'react'
import { fakePayments } from '../../../lib/payments/fake'
import { clocksNow, firstTipFor } from '../../../lib/payments/firstTipRequest'
import { convertedMoney, money } from '../../../lib/payments/money'
import { shellRuntime } from '../../../lib/payments/runtime'
import { paymentsStore } from '../../../lib/payments/store'
import { targetKey } from '../../../lib/payments/target'
import { effectiveChoice, tipChoices } from '../../../lib/payments/views'
import type {
  BalanceView,
  FirstTipRequest,
  Money,
  PaymentsRuntime,
  TipController,
  TipPhase,
  TipTarget,
  UnavailableReason,
} from '../../../lib/payments/types'
import type { RefillAsk } from '../../../lib/pocket/practiceRefill'
import type { BalanceReading } from '../../../shell/balance'
import { setUpNewKey, withNewKey } from '../newKey'

export type Scenario =
  | 'ready'
  | 'signed-out'
  | 'no-balance'
  | 'unavailable'
  /** Refused with today's limit (`TAB_DAILY_LIMIT`), or with `code=<code>`. */
  | 'failed'
  /** Refused as while no tip is accepted for now (`TAB_NOT_READY`). */
  | 'not-ready'
  /** A refusal no retry can change (the signer's stop: wrong Tab). */
  | 'failed-final'
  /** Tips from the balance paused on this device (the price moved). */
  | 'price-paused'
  /** The price pause met only at a press: the signer's stop for it. */
  | 'price-at-press'
  | 'failed-unknown'
  /** An answer that is late: after 6 s of Sending, the money layer checks
   * the tip ('checking') until the answer comes. */
  | 'late'
  /** Sent, and no answer says whether the tip went through. */
  | 'unconfirmed'
  /** The press prepares (the read lists its request as pending, with
   * `recent=own`), and the next prepare for the same choice is refused
   * with `TAB_TIP_PENDING`: the first prepare holds it. */
  | 'pending-own'
  /** An accepted tip whose "Sent" stays: the bar's return to idle is off. */
  | 'sent-stays'
  | 'needs-funds'
  | 'no-price'
  | 'own-article'
  | 'not-tippable'
  | 'loading'
  | 'device'
  /** Tips paused: the backend's state is too old to accept a tip. */
  | 'paused'
  /** A balance, on a browser whose key storage cannot open. */
  | 'no-key'

const params = new URLSearchParams(location.search)
export let scenario = (params.get('pay') ?? 'ready') as Scenario
const run = params.get('run') ?? 'default'
const OUTBOX = `read-fixture:outbox:${run}`

/**
 * The layer's base views: its signed-out offers (`offer=low`, today's cap
 * of about 64¢: 10¢, 25¢, 50¢; `offer=high`: $1 and up), loading and
 * unavailable; otherwise ready.
 */
let base = fakePayments(
  scenario === 'signed-out'
    ? params.get('offer') === 'high'
      ? 'signed-out-dollar'
      : 'signed-out'
    : scenario === 'loading'
      ? 'loading'
      : scenario === 'unavailable'
        ? 'unavailable'
        : 'ready'
)

type Sent = { requestId: string; cents: number; target: TipTarget }

/** `exact=1`: a new reader's balance as the server counts it: only money from
 * Quilltip, in exact cents. After one tip it names that tip (`onlyTip`). */
const exact = params.get('exact') === '1'
const figure = (cents: number) => (exact ? money(cents) : convertedMoney(cents))
/** The requests the fixture's server took from this page. */
const taken: string[] = []

let state = {
  cents: 100,
  // Short of the $1 default when blocked on the balance. Nothing: all of the
  // practice money tipped, on a phone that holds no key (`practiceLeft=0`).
  available:
    scenario === 'needs-funds'
      ? 40
      : scenario === 'device' && params.get('practiceLeft') === '0'
        ? 0
        : 1840,
  online: navigator.onLine,
  phase: { phase: 'idle' } as TipPhase,
  /** `device`: quick tips were set up here (the quick-tips stand-in). */
  setUp: false,
  /** `failed-final`: the target whose controller holds the refusal; the
   * engine keeps one controller per target, so every other is idle. */
  finalFor: null as string | null,
  /** The amounts for what is left to spend; null: every amount. */
  left: null as Money[] | null,
}
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())
const set = (next: Partial<typeof state>) => {
  state = { ...state, ...next }
  emit()
}
/** The quick-tips stand-in finished: this device can tip now. */
export const setUpQuickTipsHere = () => set({ setUp: true })
/** Set up in another tab: `window.__setUpElsewhere()`. */
;(window as unknown as { __setUpElsewhere: () => void }).__setUpElsewhere =
  setUpQuickTipsHere
/** The signed-out reader made an account here (./cold.ts): signed in, with
 * `cents` of practice money. `thenPay=`: how a tip from it goes. */
export function signInHere(cents: number) {
  scenario = (params.get('thenPay') ?? 'ready') as Scenario
  base = fakePayments('ready')
  set({ available: cents })
}
/** The money a reader was short of arrived: `window.__moneyArrives()`. */
;(window as unknown as { __moneyArrives: () => void }).__moneyArrives = () =>
  signInHere(1840)
/** An earlier tip took its money, or the tip on its way: from its press it
 * counts as spent. `window.__leavesToSpend(cents)`. The amounts, and the one
 * on the button, are the layer's own for that; too little for any: none. */
;(
  window as unknown as { __leavesToSpend: (cents: number) => void }
).__leavesToSpend = (spendableCents) => {
  const { amounts } = tipChoices({
    minCents: 10,
    perTipCents: 500,
    dailyLeftCents: 10_000,
    spendableCents,
  })
  if (!amounts.length) {
    scenario = 'needs-funds'
    return set({ available: spendableCents })
  }
  set({
    available: spendableCents,
    left: amounts.map(money),
    cents: effectiveChoice(null, amounts)!,
  })
}
/** The account's tips are stopped (a passkey of it is being removed), with
 * any scenario: `stopped=1`, or `window.__tipsStop(on)`. */
let tipsStopped = params.get('stopped') === '1'
;(window as unknown as { __tipsStop: (on: boolean) => void }).__tipsStop = (
  on
) => {
  tipsStopped = on
  set({})
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// The connection is the browser's. Back online, an offline tip control
// returns to idle, as the layer's controller does.
window.addEventListener('offline', () => set({ online: false }))
window.addEventListener('online', () =>
  set({
    online: true,
    ...(state.phase.phase === 'offline'
      ? { phase: { phase: 'idle' } as TipPhase }
      : {}),
  })
)

function readOutbox(): Sent[] {
  try {
    return JSON.parse(localStorage.getItem(OUTBOX) ?? '[]') as Sent[]
  } catch {
    return []
  }
}
function writeOutbox(entries: Sent[]) {
  localStorage.setItem(OUTBOX, JSON.stringify(entries))
  publishPending()
}
/** The store's list of this reader's tips with no answer yet, per article,
 * as the engine publishes it from its outbox: one entry per tip. */
function publishPending() {
  const pending: Record<string, string[][]> = {}
  for (const entry of readOutbox()) {
    const article = (entry.target as { articleId: string }).articleId
    ;(pending[article] ??= []).push([entry.requestId])
  }
  if (JSON.stringify(paymentsStore.get().pending) !== JSON.stringify(pending))
    paymentsStore.set({ pending })
}
// Kept as the engine keeps it: a change elsewhere (a session read, say)
// that clears the list is followed by the outbox's own again.
paymentsStore.subscribe(publishPending)
publishPending()

async function post(entry: Sent): Promise<boolean> {
  const response = await fetch(`/api/tips?run=${run}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(entry),
  })
  return response.ok
}

/** Sends what a reload interrupted, unchanged; the server dedupes. */
async function flushOutbox() {
  for (const entry of readOutbox()) {
    // Removed once the server answered, whatever it said.
    if (
      await post(entry).then(
        () => true,
        () => false
      )
    )
      writeOutbox(readOutbox().filter((e) => e.requestId !== entry.requestId))
  }
}
void flushOutbox()

const AMOUNTS = [100, 200, 300, 500, 1000].map(money)
const LIMITS = {
  perTip: money(1000),
  dailyLeft: money(5000),
  minTip: money(10),
  defaultTip: money(100),
}

function unavailable(): UnavailableReason | null {
  switch (scenario) {
    case 'signed-out':
      return 'signed-out'
    case 'unavailable':
      return 'not-loaded'
    case 'own-article':
      return 'own-article'
    case 'not-tippable':
      return 'not-tippable'
  }
  if (tipsStopped) return 'passkey-change'
  switch (scenario) {
    case 'no-balance':
      return 'no-balance'
    case 'device':
      return state.setUp ? null : 'device'
    case 'paused':
      return 'settlement-off'
    case 'price-paused':
      return 'price-paused'
    case 'no-key':
      return 'device'
    default:
      return null
  }
}

// Read at each use: practice money again (`?refill=`) turns a blocked
// account into one that can tip.
const blocked = (): TipController['blocked'] =>
  scenario === 'needs-funds' || (scenario === 'device' && state.available === 0)
    ? 'balance'
    : scenario === 'no-price'
      ? 'price'
      : null
/** No amount fits: loading, signed out, unavailable or blocked. */
// No balance: the layer has no amounts and no limits to offer, as live.
const noAmount = () =>
  blocked() !== null ||
  scenario === 'no-balance' ||
  scenario === 'loading' ||
  scenario === 'signed-out' ||
  scenario === 'unavailable'

/** A press taken whose "sending" is not published yet. */
let taking = false

async function tip(target: TipTarget, first?: FirstTipRequest) {
  if (taking || state.phase.phase === 'sending' || noAmount()) return
  const amount = money(state.cents)
  if (!state.online) return set({ phase: { phase: 'offline', amount } })
  if (state.cents > state.available)
    return set({
      phase: {
        phase: 'needs-funds',
        amount,
        available: convertedMoney(state.available),
      },
    })
  // As the engine's: a first tip goes under its gift ask's own request.
  const requestId =
    (first && firstTipFor(first, target, state.cents, clocksNow()))
      ?.requestId ?? `req-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const entry: Sent = { requestId, cents: state.cents, target }
  writeOutbox([...readOutbox(), entry])
  // As the page's engine: the press is taken at once, and its state is
  // published one task later. What is drawn between the two is seen.
  taking = true
  await new Promise<void>((next) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => next()
    port2.postMessage(null)
  })
  taking = false
  set({ phase: { phase: 'sending', requestId, amount } })
  if (scenario === 'pending-own')
    (
      window as unknown as { recent?: { add(outcome: unknown): void } }
    ).recent?.add({
      requestId,
      articleId: target.articleId,
      amountCents: state.cents,
      state: 'pending',
      passage:
        target.kind === 'passage'
          ? {
              text: target.passage.text,
              startOffset: target.passage.startOffset,
              endOffset: target.passage.endOffset,
            }
          : null,
    })
  // A late answer: the money layer checks the tip while it waits.
  const late =
    scenario === 'late'
      ? setTimeout(() => {
          if (state.phase.phase === 'sending')
            set({ phase: { phase: 'checking', requestId, amount } })
        }, 6000)
      : undefined
  let ok: boolean
  try {
    // A refusal comes back from the server too: one round trip (held by
    // `/api/hold` like an answer), so "Sending" shows first, as it does.
    ok =
      refusedAfterRefill() !== null ||
      // The wallet approved this device again: the server takes the next tip.
      (scenario === 'failed' && !state.setUp) ||
      scenario === 'not-ready' ||
      scenario === 'failed-final' ||
      scenario === 'price-at-press' ||
      scenario === 'failed-unknown' ||
      scenario === 'unconfirmed' ||
      scenario === 'pending-own'
        ? await fetch(`/api/wait?run=${run}`).then(() => false)
        : await post(entry)
  } catch {
    // No answer (a reload, a lost connection): the outcome is unknown, so
    // the tip stays in the outbox and stays "Sending".
    return
  } finally {
    clearTimeout(late)
  }
  writeOutbox(readOutbox().filter((e) => e.requestId !== requestId))
  // `failed`: a confirmed refusal (nothing was charged). `failed-unknown`:
  // a code the table has no row for, which proves nothing either way.
  // `failed-final`: a refusal no retry can change, as the engine marks it.
  const afterRefill = refusedAfterRefill()
  if (!ok && afterRefill !== null)
    return set({ phase: { phase: 'failed', code: afterRefill, amount } })
  if (!ok)
    return set({
      finalFor: scenario === 'failed-final' ? targetKey(target) : null,
      phase:
        scenario === 'unconfirmed'
          ? { phase: 'unconfirmed', amount, requestId }
          : scenario === 'price-at-press'
            ? { phase: 'failed', code: 'STOPPED_price_out_of_bounds', amount }
            : scenario === 'failed-final'
              ? {
                  phase: 'failed',
                  code: 'STOPPED_wrong_tab',
                  amount,
                  final: 'mismatch',
                }
              : {
                  phase: 'failed',
                  code:
                    scenario === 'failed'
                      ? (params.get('code') ?? 'TAB_DAILY_LIMIT')
                      : scenario === 'not-ready'
                        ? 'TAB_NOT_READY'
                        : scenario === 'pending-own'
                          ? 'TAB_TIP_PENDING'
                          : 'FIXTURE',
                  amount,
                },
    })
  taken.push(requestId)
  set({
    available: state.available - entry.cents,
    phase: { phase: 'sent', requestId, amount },
  })
}

function controller(target: TipTarget): TipController {
  return {
    // As the engine's: the target this controller sends for.
    target,
    state:
      state.finalFor !== null && state.finalFor !== targetKey(target)
        ? { phase: 'idle' }
        : state.phase,
    amount: noAmount() ? null : money(state.cents),
    blocked: blocked(),
    amounts: noAmount() ? [] : (state.left ?? AMOUNTS),
    setAmount: (cents) => set({ cents }),
    tip: (options) => tip(target, options?.first),
    reset: () => {
      if (scenario === 'sent-stays' && state.phase.phase === 'sent') return
      set({ phase: { phase: 'idle' }, finalFor: null })
    },
    ready: scenario !== 'loading',
    warming: false,
    queued: false,
    missed: false,
    unavailable: unavailable(),
    // Always present: the layer's public offer while signed out, else null.
    signedOut: scenario === 'signed-out' ? base.tip.signedOut : null,
  }
}

/** The device as the layer reads it: `device` is not set up (`?key=` picks
 * why: `none` by default); `no-key` cannot open key storage. */
function deviceOf(): Partial<
  Pick<BalanceView, 'device' | 'deviceReady' | 'deviceKind'>
> {
  if (scenario === 'no-key')
    return {
      device: 'unavailable',
      deviceReady: false,
      deviceKind: 'storage-unavailable',
      // `?cause=no-lock`: the layer's reason (a newer field of the view).
      ...((params.get('cause') === 'no-lock'
        ? { deviceCause: 'no-lock' }
        : {}) as object),
    }
  if (scenario === 'device')
    return {
      device: 'needs-setup',
      deviceReady: false,
      deviceKind: (params.get('key') ?? 'none') as BalanceView['deviceKind'],
    }
  return {}
}

/** `holds=practice`: only practice money: all of it tipped, or (with
 * `pay=needs-funds`) a few cents of it left. `practiceKey=none`: this phone
 * holds no live key for it; `practiceKey=unread`: this browser's keys were
 * not read; `practiceLeft=<cents>`: what is left of it before a grant. */
const holds = params.get('holds') === 'practice' ? 'practice' : null
/** `window.__firstTipAgain(true)`: the server's word that this reader, whose
 * account did not open, may start the first tip again; false takes it back. */
let againNow = false
;(
  window as unknown as { __firstTipAgain: (now: boolean) => void }
).__firstTipAgain = (now) => {
  againNow = now
  cachedBalance = null
  set({})
}
const practiceLeft = params.get('practiceLeft')
const practiceKey = params.get('practiceKey')
const practiceOf = (left: Money = money(0)): Partial<BalanceView> => {
  if (againNow)
    return {
      practice: {
        started: false,
        keyHere: false,
        grantsOn: true,
        grantWaiting: false,
        first: 'fixture-passkey',
        unopened: true,
      },
    }
  if (!holds) return {}
  const landed = refilled === 'landed'
  const keyHere = !practiceKey || (landed && scenario !== 'device')
  return {
    holds,
    practiceLeft:
      practiceLeft === null || landed ? left : money(Number(practiceLeft)),
    practice: {
      started: true,
      keyHere,
      grantsOn: true,
      grantWaiting: refilled === 'waiting',
      // As `balanceViewOf` reads it: the phone whose key the server raises,
      // or, with a new key, one that is known to hold none.
      ...(!refillFor || practiceKey === 'unread'
        ? {}
        : keyHere
          ? { refillFor }
          : { refillNew: { refillFor, signedInUntil } }),
    },
  }
}

// Practice money again (`?refill=`, with `holds=practice&acct=passkey`):
// the fixture's server, as the balance page's fixture has it: absent, the
// ask is there and the server offers none. `setOffer()` is the server's
// next offer (null: none); a grant ends it. A grant adds
// a whole gift to the cents left (40 left and a 500 gift read 540). `ok`:
// the grant is in the balance when the answer comes, and the account can tip;
// `late`: granted, in the balance only after `landRefill()`; `slow`: no
// answer until `answerRefill()`, then as `ok`; `none`: no answer at all;
// any other value: the server's refusal code. `refillAsks` holds the offer
// each press was for.
// `new-key` (with `practiceKey=none`): that press is the app's own, with the
// passkey's prompt it may open (../newKey, which has its own switches), and
// the bar reads the app's own money store, which that sign-in clears.
// `landMoney()`: the grant is in the balance, and this browser has not read
// the key that came with it yet (`readKey()`).
// `afterRefill=<code>`: see `refusedAfterRefill`.
const refill = params.get('refill')
const GIFT_CENTS = 500
/** Until when this session's passkey sign-in counts (`new-key`). */
let signedInUntil: number | null = null
let refillFor: string | null = refill ? 'offer-1' : null
let refilled: 'no' | 'waiting' | 'landed' = 'no'
// `afterRefill=<code>`: once the grant is in the balance, the server
// refuses every tip from this phone with that code (a grant that raised
// another phone's key: `TAB_GIFT_TOPPING_UP`). The balance and the
// practice key here stay as they are.
const refusedAfterRefill = () =>
  refilled === 'landed' ? params.get('afterRefill') : null
let answerRefill: (() => void) | null = null
function landMoney(then = scenario) {
  // The cents left before the grant: none with no balance, else the state's.
  const left = scenario === 'no-balance' ? 0 : state.available
  refilled = 'landed'
  refillFor = null
  scenario = then
  set({ available: left + GIFT_CENTS })
}
function landRefill() {
  base = fakePayments('ready')
  landMoney('ready')
}
function readKey() {
  base = fakePayments('ready')
  scenario = 'ready'
  set({})
}
const refillAsk: RefillAsk = async (asked) => {
  refillWindow.refillAsks.push(asked.refillFor)
  if (refill === 'slow') await new Promise<void>((go) => (answerRefill = go))
  if (refill === 'none') return { ok: false, code: null }
  if (refill === 'ok' || refill === 'slow') {
    landRefill()
    return { ok: true, ready: true }
  }
  if (refill === 'late') {
    refilled = 'waiting'
    refillFor = null
    set({})
    return { ok: true, ready: false }
  }
  return { ok: false, code: refill }
}
const refillWindow = Object.assign(
  window as unknown as {
    refillAsks: string[]
    answerRefill: () => void
    landRefill: () => void
    landMoney: () => void
    readKey: () => void
    setOffer: (next: string | null) => void
  },
  {
    refillAsks: [],
    answerRefill: () => answerRefill?.(),
    landRefill,
    landMoney: () => landMoney(),
    readKey,
    setOffer: (next: string | null) => {
      refillFor = next
      set({})
    },
  }
)

function balanceView(s: typeof state): BalanceView {
  if (scenario === 'signed-out' || scenario === 'loading') return base.balance
  if (scenario === 'unavailable') return base.balance
  const closed: Partial<BalanceView> = tipsStopped
    ? { backupClosed: { mode: 'wait', cause: 'removal' } }
    : {}
  if (scenario === 'no-balance')
    return {
      ...base.balance,
      ...closed,
      status: 'none',
      available: money(0),
      amounts: [],
      limits: null,
      ...deviceOf(),
      ...practiceOf(),
    }
  return {
    ...base.balance,
    ...closed,
    ...deviceOf(),
    available: scenario === 'no-price' ? null : figure(s.available),
    ...practiceOf(convertedMoney(s.available)),
    ...(exact && {
      holds: 'practice' as const,
      practiceLeft: money(s.available),
      ...(taken.length === 1 && {
        onlyTip: { requestId: taken[0]!, gift: money(GIFT_CENTS) },
      }),
    }),
    price: scenario === 'no-price' ? null : base.balance.price,
    noAmountReason:
      scenario === 'no-price'
        ? 'price'
        : scenario === 'needs-funds'
          ? 'balance'
          : null,
    limits: LIMITS,
    amounts: noAmount() ? [] : (state.left ?? AMOUNTS),
    online: s.online,
  }
}

let cached: {
  key: unknown
  target: TipTarget
  waits: boolean
  value: TipController
} | null = null
let cachedBalance: { key: unknown; value: BalanceView } | null = null

const newKey = withNewKey
  ? setUpNewKey({
      reader: 'u1',
      figures(until) {
        signedInUntil = until
        const { registrations } = paymentsStore.get()
        return {
          shells: 1,
          balance: balanceView(state),
          tips: Object.fromEntries(
            Object.entries(registrations).map(([id, { target }]) => [
              id,
              controller(target),
            ])
          ),
        }
      },
      give: (offer) => refillAsk({ refillFor: offer }),
    })
  : null
if (newKey) {
  listeners.add(newKey.show)
  // A control for another line has its controller at once, as the engine's.
  let known = paymentsStore.get().registrations
  paymentsStore.subscribe(() => {
    const { registrations } = paymentsStore.get()
    if (registrations === known) return
    known = registrations
    newKey.show()
  })
}
const practiceAsk = newKey ? newKey.asking(refillAsk) : refillAsk

/** The layer's runtime (`PaymentsRuntime`), for `PaymentsRuntimeContext`. */
export const fakeRuntime: PaymentsRuntime = {
  usePracticeAsk: () => practiceAsk,
  useActivity: (role) =>
    role === 'reader' ? base.readerActivity : base.writerActivity,
  useEarnings: () => base.earnings,
  useBalance() {
    const s = useSyncExternalStore(subscribe, () => state)
    const waits = useSyncExternalStore(subscribe, layerWaits)
    if (waits) return WAITING_BALANCE
    if (cachedBalance?.key !== s)
      cachedBalance = { key: s, value: balanceView(s) }
    return cachedBalance.value
  },
  useTip(target) {
    const s = useSyncExternalStore(subscribe, () => state)
    const waits = useSyncExternalStore(subscribe, layerWaits)
    if (
      !cached ||
      cached.key !== s ||
      cached.target !== target ||
      cached.waits !== waits
    )
      cached = {
        key: s,
        target,
        waits,
        value: waits ? waitingController(target) : controller(target),
      }
    return cached.value
  },
  ...(newKey && {
    useBalance: shellRuntime.useBalance,
    useTip: shellRuntime.useTip,
  }),
}

/**
 * When the session answers: at once, or after `?auth=delay-<ms>` (the
 * reading is `loading` until then, as before Convex auth answers).
 */
const authDelay = Number(
  /^delay-(\d+)$/.exec(params.get('auth') ?? '')?.[1] ?? 0
)
let authAnswered = authDelay === 0
if (!authAnswered)
  setTimeout(() => {
    authAnswered = true
    emit()
  }, authDelay)

/**
 * `?wait=live`: while the session has no answer the layer says what the
 * app's own says then (lib/payments/runtime.ts, `shellController`): not
 * ready, no amounts to choose, "$1" on the button, a balance still loading.
 * Without it the fixture's controller is ready through the wait.
 * `window.__askAgain(ms)`: the page asks again who is here, for that long,
 * as for a session it has to check a second time.
 */
const liveWait = params.get('wait') === 'live'
const layerWaits = () => liveWait && !authAnswered
const WAITING_BALANCE = fakePayments('loading').balance
function waitingController(target: TipTarget): TipController {
  return {
    target,
    state: { phase: 'idle' },
    amount: money(100),
    blocked: null,
    amounts: [],
    setAmount: () => {},
    // The app's own keeps such a press for its engine. The bar never calls
    // it: a press on a controller that is not ready is the bar's to keep.
    tip: async () => {},
    reset: () => {},
    ready: false,
    warming: false,
    queued: false,
    missed: false,
    unavailable: null,
    signedOut: null,
  }
}
;(window as unknown as { __askAgain: (ms: number) => void }).__askAgain = (
  ms
) => {
  authAnswered = false
  emit()
  setTimeout(() => {
    authAnswered = true
    emit()
  }, ms)
}

/**
 * A signed-out page signed in from another tab: `window.__signInElsewhere()`
 * turns the reading signed in, as the session's answer would.
 */
let signedInElsewhere = false
;(window as unknown as { __signInElsewhere: () => void }).__signInElsewhere =
  () => {
    signedInElsewhere = true
    emit()
  }

/** The shell's balance item reads this. */
export function useFakeBalanceReading(): BalanceReading {
  const s = useSyncExternalStore(subscribe, () => state)
  useSyncExternalStore(subscribe, () => authAnswered)
  useSyncExternalStore(subscribe, () => signedInElsewhere)
  if (!authAnswered)
    return { auth: 'loading', available: null, status: 'loading' }
  if (scenario === 'signed-out' && !signedInElsewhere)
    return { auth: 'signed-out', available: null, status: 'unavailable' }
  if (scenario === 'unavailable' || scenario === 'no-price')
    return { auth: 'signed-in', available: null, status: 'unavailable' }
  return {
    auth: 'signed-in',
    available: figure(s.available),
    status: 'ready',
  }
}
