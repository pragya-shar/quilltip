import type { EarningsView, Money } from './types'
import {
  withdrawalMoney,
  type WithdrawalJob,
  type WithdrawalStatus,
} from './withdrawal'

type Quote = { baseUnits: string; money: Money }
type RequestIntent = {
  address: string
  quoted: Quote | null
  knownJobs: ReadonlySet<WithdrawalJob>
}
type Intent =
  | { kind: 'sending'; request: RequestIntent }
  | { kind: 'unknown'; request: RequestIntent }
  | { kind: 'pinned'; reply: WithdrawalStatus; quoted: Quote | null }

export type WithdrawalRead = {
  latest: WithdrawalStatus | undefined
  pinned: WithdrawalStatus | undefined
}

type Request = (address: string) => Promise<WithdrawalStatus | null>
type Refresh = () => Promise<WithdrawalStatus | undefined>

export type WithdrawalPageStatus =
  | WithdrawalStatus
  | { state: 'sending' | 'reply_unknown'; jobId: null }
  | undefined

export function withdrawalCurrent(
  intent: Intent | null,
  { latest, pinned }: WithdrawalRead
): WithdrawalPageStatus {
  if (!intent) return latest
  if (intent.kind === 'sending') return { state: 'sending', jobId: null }
  if (intent.kind === 'unknown') return { state: 'reply_unknown', jobId: null }
  // A cached reply can describe progress, but cannot authorize a retry.
  return pinned &&
    (pinned.jobId === intent.reply.jobId || pinned.jobId === null)
    ? pinned
    : { ...intent.reply, canRequest: false }
}

export function withdrawalEntry(
  intent: Intent | null,
  read: WithdrawalRead
): WithdrawalPageStatus {
  const current = withdrawalCurrent(intent, read)
  // A refill is an option at the balance. It never changes an open receipt.
  if (
    read.latest?.state === 'ready' &&
    read.latest.canRequest &&
    (current?.state === 'received' ||
      current?.state === 'claimed_elsewhere' ||
      current?.state === 'nothing_ready')
  )
    return read.latest
  return current
}

function requestable(
  status: WithdrawalPageStatus
): status is WithdrawalStatus & {
  address: string
} {
  return (
    (status?.state === 'ready' || status?.state === 'not_sent') &&
    status.canRequest &&
    Boolean(status.address)
  )
}

export function withdrawalReceipt(
  status: WithdrawalPageStatus,
  intent: Intent | null,
  formatToken: (units: string) => string
) {
  if (status?.state !== 'received' || !status.amountBaseUnits) return null
  const quote = intent?.kind === 'pinned' ? intent.quoted : null
  return quote?.baseUnits === status.amountBaseUnits
    ? { display: quote.money.display, spoken: quote.money.spoken }
    : { display: formatToken(status.amountBaseUnits), spoken: undefined }
}

/** One intent per page client. A sheet can close without interrupting it. */
export function createWithdrawalStore() {
  let intent: Intent | null = null
  const getSnapshot = () => intent
  const seen = new Set<WithdrawalJob>()
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  function publish(next: Intent | null) {
    intent = next
    listeners.forEach((listener) => listener())
  }
  function observe(status: WithdrawalStatus | undefined, fresh = false) {
    if (!status) return
    if (status.jobId) seen.add(status.jobId)
    if (intent?.kind !== 'unknown') return
    const { request } = intent
    if (
      status.jobId &&
      status.address === request.address &&
      !request.knownJobs.has(status.jobId)
    )
      publish({ kind: 'pinned', reply: status, quoted: request.quoted })
    else if (fresh && !status.jobId) publish(null)
  }
  return {
    getSnapshot,
    subscribe,
    observe,
    open(read: WithdrawalRead) {
      const entry = withdrawalEntry(intent, read)
      if (entry?.state === 'ready') {
        if (intent?.kind === 'pinned') publish(null)
      } else if (!intent && read.latest?.jobId) {
        publish({ kind: 'pinned', reply: read.latest, quoted: null })
      }
    },
    async start(
      read: WithdrawalRead,
      earnings: EarningsView,
      send: Request,
      refresh: Refresh
    ) {
      const status = withdrawalCurrent(intent, read)
      if (!requestable(status)) return
      const amount = status.amountBaseUnits
      const money = withdrawalMoney(earnings, amount)
      const knownJobs = new Set(seen)
      if (read.latest?.jobId) knownJobs.add(read.latest.jobId)
      if (status.jobId) knownJobs.add(status.jobId)
      const request: RequestIntent = {
        address: status.address,
        quoted: money && amount ? { baseUnits: amount, money } : null,
        knownJobs,
      }
      publish({ kind: 'sending', request })
      const reply = await Promise.resolve()
        .then(() => send(request.address))
        .catch(() => undefined)
      if (
        reply !== undefined &&
        (!reply?.jobId || reply.address === request.address)
      ) {
        publish(
          reply?.jobId
            ? { kind: 'pinned', reply, quoted: request.quoted }
            : null
        )
        return
      }
      const unknown = { kind: 'unknown' as const, request }
      publish(unknown)
      // The watched result can still be the ready value from before the
      // tap. Only a fresh read can establish that there is no job.
      const answer = await refresh().catch(() => undefined)
      if (getSnapshot() === unknown) observe(answer, true)
    },
  }
}

export type WithdrawalStore = ReturnType<typeof createWithdrawalStore>
