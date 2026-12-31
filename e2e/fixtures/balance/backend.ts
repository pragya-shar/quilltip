/**
 * The balance fixture's stand-in backend, in the page and kept in
 * `localStorage`, so a reload or a new tab sees the same "server". It
 * answers the functions the payments runtime reads and calls, with the same
 * shapes and the same exactly-once rules as Convex (`convex/balance.ts`,
 * `convex/activity.ts`, `convex/earnings.ts`, `tabs.prepareTip` idempotent on
 * `requestId`, `tabs.submitTip` idempotent on the prepared tip). It keeps a
 * number for each reader and compares every press with it, as
 * `convex/lib/chain/tipRevision.ts` does. Tests drive it through
 * `window.__fixture`. Signed in, it keeps a session token for the
 * user under the deployment's key, as Convex Auth does, whose pair matches
 * `balance.session`'s `userId` and `sessionId`.
 */
import { tokenKey } from '../../../lib/payments/store'
import type { RevisionStep } from '../../../lib/payments/crossedPress'

type User = 'a' | 'b' | 'w'
type Status = 'ACCEPTED' | 'SETTLED' | 'SHORTFALL' | 'UNPAID' | 'REJECTED'

type Receipt = {
  id: string
  requestId: string
  prepareId: string
  reader: User
  amountCents: number
  base: string
  status: Status
  at: number
  passage: string | null
  signature: string
  txHash: string | null
  /** For a tip paid short: the cents of it already paid. */
  paidCents?: number
}

/** A reader's number, and when another press last changed it. */
type TipNumber = {
  count: number
  changedAt: number
  /** The press whose prepare changed it; null: an acceptance. */
  changedBy: string | null
  otherChangedAt: number | null
}

/** What is kept of the press that has a prepared tip (`tipPresses`). */
type PressRow = {
  id: string
  step: RevisionStep
  steppedAt: number
  beforeAt: number | null
  /** The step of its acceptance. */
  accepted?: RevisionStep & { at: number }
}

type Prepared = {
  press: PressRow
  closed?: boolean
  prepareId: string
  requestId: string
  reader: User
  amountCents: number
  base: string
  passage: string | null
  highlight: { startOffset: number; endOffset: number } | null
  createdAt: number
}

export type FixtureState = {
  seed: string
  user: User | null
  authLoading: boolean
  /** Queries answer `undefined` (loading) while true. */
  hold: boolean
  price: number
  accounts: Partial<Record<User, { confirmed: string }>>
  receipts: Receipt[]
  prepared: Prepared[]
  numbers: Partial<Record<User, TipNumber>>
  latencyMs: number
  /** A voucher is accepted as it arrives and only the answer is late;
   * otherwise it is on its way for as long, and dies with its page. */
  lateAnswer?: boolean
  failSubmit: string | null
  collectedCents: number
  collectedBase: string
  calls: { prepare: number; submit: number; refused: number }
  /** `balance:session` is missing on the backend, or throws. */
  sessionFault: 'missing' | 'throwing' | null
  perTipCents: number
}

const KEY = 'qt-fixture-backend'
const ADDRESS: Record<User, string> = {
  a: 'GAREADERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  b: 'GBREADERBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  w: 'GWRITERWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
}
const TAB = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const ARTICLE_TITLE = 'Leave It Overnight'

const listeners = new Set<() => void>()
let version = 0
let state: FixtureState = load()
writeToken()

function fresh(seed: string): FixtureState {
  return {
    seed,
    user: null,
    authLoading: false,
    hold: false,
    price: 0.35,
    accounts: {},
    receipts: [],
    prepared: [],
    numbers: {},
    latencyMs: 120,
    failSubmit: null,
    collectedCents: 0,
    collectedBase: '0',
    calls: { prepare: 0, submit: 0, refused: 0 },
    sessionFault: null,
    perTipCents: 500,
  }
}

function load(): FixtureState {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return JSON.parse(raw) as FixtureState
  } catch {
    // A fresh backend.
  }
  return fresh('none')
}

/** The session token Convex Auth would keep for the signed-in user. */
function writeToken() {
  const key = tokenKey()
  if (!key) return
  try {
    if (!state.user) {
      localStorage.removeItem(key)
      return
    }
    const sub = `user-${state.user}|session-${state.user}`
    const payload = btoa(JSON.stringify({ sub }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    localStorage.setItem(key, `fixture.${payload}.token`)
  } catch {
    // Memory only.
  }
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // Memory only.
  }
  writeToken()
  version++
  cache.clear()
  for (const l of listeners) l()
}

window.addEventListener('storage', (event) => {
  if (event.key !== KEY) return
  state = load()
  version++
  cache.clear()
  for (const l of listeners) l()
})

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const getVersion = () => version
export const current = () => state

export function reset(seed: string, apply: (s: FixtureState) => void) {
  state = fresh(seed)
  apply(state)
  save()
}

export function update(apply: (s: FixtureState) => void) {
  apply(state)
  save()
}

const STROOPS = 10_000_000
const toBase = (cents: number) =>
  BigInt(Math.floor((cents * STROOPS) / (state.price * 100)))
const toCents = (base: bigint) =>
  base <= BigInt(0)
    ? 0
    : Math.floor((Number(base) * state.price * 100) / STROOPS)
const share = (cents: number) => Math.round(cents * 0.975 * 10_000) / 10_000
const grid = (cents: number) => Math.round(cents * 10_000) / 10_000
const reserves = (s: Status) => s === 'ACCEPTED' || s === 'SHORTFALL'

function session(user: User) {
  const base = {
    userId: `user-${user}`,
    sessionId: `session-${user}`,
    accountAddress: ADDRESS[user],
    network: 'testnet' as const,
    wallet: { address: ADDRESS[user], verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: state.price, at: Date.now() }],
    ledger: { sequence: 2_000_000, closedAt: Date.now() },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    comparesTips: true as const,
  }
  const account = state.accounts[user]
  if (!account)
    return {
      ...base,
      status: 'none' as const,
      tokens: [],
      availableCents: 0,
      pendingCents: 0,
      limits: null,
      devices: [],
      recentRequestIds: [],
      onChain: false,
    }
  const mine = state.receipts.filter((r) => r.reader === user)
  const reserved = mine
    .filter((r) => reserves(r.status))
    .reduce((sum, r) => sum + BigInt(r.base), BigInt(0))
  const free = BigInt(account.confirmed) - reserved
  const available = free > BigInt(0) ? free : BigInt(0)
  return {
    ...base,
    status: 'open' as const,
    tokens: [
      {
        token: 'xlm',
        contractId: 'CDLZ',
        confirmed: account.confirmed,
        outstanding: reserved.toString(),
        available: available.toString(),
        availableCents: toCents(available),
      },
    ],
    availableCents: toCents(available),
    pendingCents: mine
      .filter((r) => reserves(r.status))
      .reduce((sum, r) => sum + r.amountCents, 0),
    limits: {
      perTipCents: state.perTipCents,
      dailyCents: 2000,
      acceptedDay: new Date().toISOString().slice(0, 10),
      acceptedTodayCents: 0,
      minTipCents: 4,
      quickTipMaxCents: 500,
      defaultTipCents: 100,
    },
    devices: [
      {
        keyId: 0,
        publicKey: `key-${user}`,
        validUntilLedger: 3_000_000,
        revoked: false,
      },
    ],
    recentRequestIds: [...mine]
      .sort((x, y) => y.at - x.at)
      .slice(0, 20)
      .map((r) => r.requestId),
    onChain: true,
  }
}

/** The first part of every number, and of the request ids made with one. */
const RENEWAL_TEXT = '0'.repeat(16)

/** What `balance.tipRevision` says, and what a refusal brings. */
const numberOf = (user: User) =>
  `${RENEWAL_TEXT}:${state.numbers[user]?.count ?? 0}`

/** Gives the reader a new number, as `changeRevision` on the server. `by`: the
 * press whose prepare does so; null: an acceptance, which counts as another
 * press's change for every press. */
function changeNumber(user: User, by: string | null) {
  const was = state.numbers[user]
  const from = numberOf(user)
  const at = Math.max(Date.now(), was?.changedAt ?? 0)
  const own = !!was && by !== null && was.changedBy === by
  const otherAt = (own ? was.otherChangedAt : was?.changedAt) ?? null
  state.numbers[user] = {
    count: (was?.count ?? 0) + 1,
    changedAt: at,
    changedBy: by,
    otherChangedAt: otherAt,
  }
  return { step: { from, to: numberOf(user) }, at, otherAt }
}

/** The reader's other tips that stood at this one's step (`otherOpenTips`):
 * made before it, and open still or accepted since. Here a prepared tip can be
 * sent until it is closed. */
const otherOpen = (own: Prepared) =>
  state.prepared
    .filter(
      (p) =>
        p !== own &&
        p.reader === own.reader &&
        !p.closed &&
        p.press.steppedAt <= own.press.steppedAt &&
        (!p.press.accepted || p.press.accepted.at >= own.press.steppedAt)
    )
    .map((p) => p.requestId)

function entry(r: Receipt, role: 'reader' | 'writer') {
  const state_ =
    r.status === 'ACCEPTED'
      ? 'accepted'
      : r.status === 'SETTLED'
        ? 'on-chain'
        : 'not-paid'
  const reason =
    r.status === 'SHORTFALL'
      ? 'shortfall'
      : r.status === 'UNPAID'
        ? 'expired'
        : r.status === 'REJECTED'
          ? 'rejected'
          : null
  const paid = r.status === 'SETTLED' ? r.amountCents : (r.paidCents ?? 0)
  const net = (
    BigInt(r.base) -
    (BigInt(r.base) * BigInt(250)) / BigInt(10_000)
  ).toString()
  return {
    id: r.id,
    requestId: role === 'reader' ? r.requestId : null,
    role,
    counterparty:
      role === 'reader'
        ? { name: 'Ada Lovelace', username: 'ada' }
        : { name: 'A reader', username: null },
    article: {
      title: ARTICLE_TITLE,
      slug: 'leave-it-overnight',
      authorUsername: 'ada',
    },
    passage: r.passage,
    amountCents: r.amountCents,
    // Exact shares, as `activity.mine` returns them.
    netCents: share(r.amountCents),
    paidCents: paid,
    paidNetCents: share(paid),
    feeCents: grid(r.amountCents - share(r.amountCents)),
    unpaidCents: grid(r.amountCents - paid),
    unpaidNetCents: grid(share(r.amountCents) - share(paid)),
    state: state_,
    notPaidReason: reason,
    at: r.at,
    txHash: role === 'reader' ? r.txHash : null,
    baseUnits: { token: 'XLM', gross: r.base, net },
  }
}

function activity(user: User, role: 'reader' | 'writer') {
  const rows =
    role === 'reader'
      ? state.receipts.filter((r) => r.reader === user)
      : user === 'w'
        ? state.receipts
        : []
  return {
    page: [...rows].sort((x, y) => y.at - x.at).map((r) => entry(r, role)),
    isDone: true,
    continueCursor: '',
  }
}

function earnings() {
  const sum = (statuses: Status[]) =>
    state.receipts
      .filter((r) => statuses.includes(r.status))
      .reduce(
        (s, r) => Math.round((s + share(r.amountCents)) * 10_000) / 10_000,
        0
      )
  const count = (statuses: Status[]) =>
    state.receipts.filter((r) => statuses.includes(r.status)).length
  const settled = sum(['SETTLED'])
  const available = Math.max(
    0,
    Math.round((settled - state.collectedCents) * 10_000) / 10_000
  )
  return {
    writerAddress: ADDRESS.w,
    pendingCents: sum(['ACCEPTED']),
    availableCents: available,
    collectedCents: state.collectedCents,
    totalCents: sum(['ACCEPTED']) + available + state.collectedCents,
    onHoldCents: sum(['SHORTFALL']),
    notPaidCents: sum(['UNPAID', 'REJECTED']),
    pendingCount: count(['ACCEPTED']),
    oldestPendingAt: state.receipts
      .filter((r) => r.status === 'ACCEPTED')
      .reduce<
        number | null
      >((oldest, r) => (oldest === null || r.at < oldest ? r.at : oldest), null),
    settledCount: count(['SETTLED']),
    onHoldCount: count(['SHORTFALL']),
    notPaidCount: count(['UNPAID', 'REJECTED']),
    baseUnits: {
      token: 'XLM' as const,
      pendingAndOnHold: '0',
      available: toBase(available).toString(),
      collected: state.collectedBase,
    },
    figures: {
      settledCents: settled,
      tabCollectedCents: state.collectedCents,
      walletCents: 0,
      settledBaseUnits: '0',
    },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
  }
}

const cache = new Map<string, unknown>()

/** A query's answer, stable per backend version (like a subscription). */
export function query(name: string, args: Record<string, unknown>): unknown {
  if (
    (name === 'balance:session' || name === 'earnings:mine') &&
    state.user &&
    state.sessionFault
  )
    throw new Error(
      state.sessionFault === 'missing'
        ? `[CONVEX Q(${name})] Server Error Could not find public function for '${name}'.`
        : `[CONVEX Q(${name})] Server Error`
    )
  if (state.hold || state.authLoading) return undefined
  const key = `${name}:${JSON.stringify(args)}`
  if (cache.has(key)) return cache.get(key)
  const user = state.user
  let value: unknown = null
  switch (name) {
    case 'balance:session':
      value = user ? session(user) : null
      break
    case 'balance:tipRevision':
      value = user
        ? {
            userId: `user-${user}`,
            sessionId: `session-${user}`,
            revision: numberOf(user),
          }
        : null
      break
    case 'balance:tipContext':
      value = {
        tippable: user !== 'w',
        reason: user === 'w' ? 'own-article' : null,
        ownArticle: user === 'w',
      }
      break
    case 'activity:mine':
      value = user
        ? activity(user, args.role as 'reader' | 'writer')
        : { page: [], isDone: true, continueCursor: '' }
      break
    case 'earnings:mine':
      // Only the writer has published; readers have no earnings to show.
      value = user ? { ...earnings(), isWriter: user === 'w' } : null
      break
    case 'balance:publicTipTerms':
      value = {
        perTipCents: 500,
        minTipCents: 4,
        quickTipMaxCents: 500,
        defaultTipCents: 100,
        priceUsd: state.price,
      }
      break
    case 'balance:acceptedRequests':
      value = user
        ? (args.requestIds as string[]).filter((id) =>
            state.receipts.some((r) => r.requestId === id && r.reader === user)
          )
        : []
      break
    default:
      value = undefined
  }
  cache.set(key, value)
  return value
}

function refuse(
  code: string,
  message: string,
  more: { tipRevision?: string } = {}
): never {
  state.calls.refused++
  save()
  throw Object.assign(new Error(message), { data: { code, message, ...more } })
}

/** The press that a call names. Pages of an earlier release name none; the
 * page here always does, so a call without one is its fault. */
function pressOf(args: Record<string, unknown>) {
  const { pressId, leftPressId } = args
  if (typeof pressId !== 'string')
    refuse('INVALID_PREPARE', 'This page names no press.')
  return { id: pressId, left: (leftPressId as string[] | undefined) ?? [] }
}

const offsetsOf = (highlight: unknown) => {
  const line = highlight as { startOffset: number; endOffset: number } | null
  return line
    ? { startOffset: line.startOffset, endOffset: line.endOffset }
    : null
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function mutate(
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  // The auth of this moment, as Convex runs a mutation.
  const user = state.user
  await wait(Math.min(state.latencyMs, 60))
  if (!user) refuse('UNAUTHENTICATED', 'Sign in first.')
  if (name === 'tabs:prepareTip') {
    state.calls.prepare++
    const press = pressOf(args)
    const seen = args.seenRevision as string | null | undefined
    if (seen === undefined || args.leftPressId === undefined)
      refuse('INVALID_PREPARE', 'Invalid press.')
    const requestId = args.requestId as string
    const present = { tipRevision: numberOf(user) }
    const existing = state.prepared.find((p) => p.requestId === requestId)
    if (existing && existing.reader !== user)
      refuse('INVALID_PREPARE', 'requestId belongs to another request.')
    const replaced = state.prepared.find(
      (p) => p.requestId === args.replacesRequestId && p.reader === user
    )
    // The tip it goes on with was accepted: it is that tip.
    for (const row of [existing, replaced]) {
      const receipt = state.receipts.find((r) => r.prepareId === row?.prepareId)
      if (!row || !receipt) continue
      const { from, to } = row.press.accepted!
      return {
        accepted: true,
        requestId: row.requestId,
        receipt: { receiptId: receipt.id },
        revision: { from, to },
      }
    }
    if (replaced && !replaced.closed)
      throw new Error('This stand-in takes no open tip over under a new id.')
    const own = existing ?? replaced
    const again = own?.press.id === press.id
    if (own && !own.closed && !again && !press.left.includes(own.press.id))
      refuse('TAB_ANOTHER_PRESS', 'Another press has this tip.')
    /** The only change since that tip was prepared is its own prepare. */
    const only = !again && own?.press.step.to === present.tipRevision
    if (
      again
        ? own.closed && own.press.step.to !== present.tipRevision
        : seen !== null &&
          seen !== present.tipRevision &&
          !(only && seen === own?.press.step.from)
    )
      refuse(
        'TAB_TIP_CROSSED',
        'Another tip was made after this press. Press again.',
        present
      )
    if (existing?.closed)
      refuse('TAB_PREPARE_EXPIRED', 'Prepare closed.', present)
    const amountCents = args.amountCents as number
    const base = existing?.base ?? toBase(amountCents).toString()
    const s = session(user)
    if (!existing && BigInt(s.tokens[0]?.available ?? '0') < BigInt(base))
      refuse('TAB_OVER_BALANCE', 'The balance is too low.')
    // The same press goes on: its step and its moments stay.
    const change = again ? null : changeNumber(user, press.id)
    const pressed: PressRow = change
      ? {
          id: press.id,
          step: change.step,
          steppedAt: change.at,
          beforeAt: only ? own!.press.beforeAt : change.otherAt,
        }
      : own!.press
    if (existing) existing.press = pressed
    const prepared: Prepared = existing ?? {
      press: pressed,
      prepareId: `prep-${requestId}`,
      requestId,
      reader: user,
      amountCents,
      base,
      passage:
        ((args.highlight as { text?: string } | null)?.text ?? null) || null,
      highlight: offsetsOf(args.highlight),
      createdAt: Date.now(),
    }
    if (!existing) state.prepared.push(prepared)
    save()
    return {
      prepareId: prepared.prepareId,
      tabContractId: TAB,
      readerAddress: ADDRESS[user],
      writer: ADDRESS.w,
      keyId: 0,
      seq: 1,
      cumulativeBefore: '0',
      amount: prepared.base,
      receipt: {
        amount: prepared.base,
        articleId: 'aa'.repeat(32),
        clientRef: prepared.prepareId,
        contentHash: 'cc'.repeat(32),
        cumulativeAfter: prepared.base,
        highlightId: null,
        seq: 1,
      },
      leafHashes: [],
      expiresAt: prepared.createdAt + 300_000,
      existing: !!existing,
      revision: pressed.step,
      otherChangeAgoMs:
        pressed.beforeAt === null
          ? null
          : Math.max(0, Date.now() - pressed.beforeAt),
      otherOpen: otherOpen(prepared),
    }
  }
  if (name === 'tabs:releasePrepare') {
    const press = pressOf(args)
    // As the server: by its request alone, or with the prepared row's id too.
    const row = state.prepared.find(
      (p) =>
        p.requestId === args.requestId &&
        (args.prepareId === undefined || p.prepareId === args.prepareId)
    )
    if (
      !row ||
      row.reader !== user ||
      state.receipts.some((r) => r.prepareId === row.prepareId)
    )
      return false
    if (![press.id, ...press.left].includes(row.press.id))
      return 'another-press'
    row.closed = true
    save()
    return true
  }
  if (name === 'tabs:checkTipRequests') {
    // As the server: by request id, and by the id of a prepared row.
    const asked = [
      ...(args.requestIds as string[]),
      ...((args.prepareIds as string[] | undefined) ?? []).map(
        (id) => `prepare:${id}`
      ),
    ]
    return asked.map((requestId) => {
      const row = state.prepared.find(
        (p) =>
          p.reader === user &&
          (p.requestId === requestId || `prepare:${p.prepareId}` === requestId)
      )
      const receipt = state.receipts.find((r) => r.prepareId === row?.prepareId)
      if (!row) return { requestId, state: 'none', checkedAt: Date.now() }
      if (receipt)
        return {
          requestId,
          state: 'accepted',
          receipt: {
            receiptId: receipt.id,
            articleId: 'article-1',
            amountCents: receipt.amountCents,
            passage: row.highlight,
            writerName: 'Ada Lovelace',
            articleTitle: ARTICLE_TITLE,
          },
        }
      return { requestId, state: row.closed ? 'closed' : 'open' }
    })
  }
  if (name === 'tabs:submitTip') {
    state.calls.submit++
    save()
    const late = state.lateAnswer === true
    if (!late) await wait(state.latencyMs)
    // Checked after the wait: a sign-out during the send refuses it.
    const now = state.user
    if (!now) refuse('UNAUTHENTICATED', 'Sign in first.')
    if (state.failSubmit) refuse(state.failSubmit, 'Refused by the fixture.')
    const prepareId = args.prepareId as string
    const prepared = state.prepared.find((p) => p.prepareId === prepareId)
    if (!prepared || prepared.reader !== now)
      refuse('TAB_PREPARE_NOT_FOUND', 'Prepared tip not found.')
    if (prepared.press.id !== pressOf(args).id)
      refuse('TAB_ANOTHER_PRESS', 'Another press has this tip.')
    if (prepared.closed) refuse('TAB_PREPARE_EXPIRED', 'Prepare closed.')
    const signature = args.signature as string
    const existing = state.receipts.find((r) => r.prepareId === prepareId)
    if (existing && existing.signature !== signature)
      refuse('TAB_DUPLICATE_REFERENCE', 'This tip was already accepted.')
    const receipt: Receipt = existing ?? {
      id: `receipt-${state.receipts.length + 1}`,
      requestId: prepared.requestId,
      prepareId,
      reader: now,
      amountCents: prepared.amountCents,
      base: prepared.base,
      status: 'ACCEPTED',
      at: Date.now(),
      passage: prepared.passage,
      signature,
      txHash: null,
    }
    if (!existing) {
      state.receipts.push(receipt)
      const { step, at } = changeNumber(now, null)
      prepared.press.accepted = { ...step, at }
    }
    save()
    if (late) await wait(state.latencyMs)
    return {
      status: 'ACCEPTED',
      receiptId: receipt.id,
      receipt: args.receipt,
      leafHashes: ['ll'.repeat(32)],
      voucher: {
        tabContractId: TAB,
        reader: ADDRESS[now],
        writer: ADDRESS.w,
        keyId: 0,
        publicKey: `key-${now}`,
        cumulative: receipt.base,
        receiptsRoot: 'rr'.repeat(32),
        signature,
        acceptor: 'acc',
        acceptanceSignature: 'accsig',
      },
      alreadyAccepted: !!existing,
      revision: {
        from: prepared.press.accepted!.from,
        to: prepared.press.accepted!.to,
      },
    }
  }
  return null
}

export const fixtureAddress = (user: User) => ADDRESS[user]
export const fixtureTab = TAB
