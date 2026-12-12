import type { EarningsView, Money } from './types'
import {
  withdrawalMoney,
  type WithdrawalJob,
  type WithdrawalStatus,
} from './withdrawal'

export const SEND_CHECK_MS = 10_000

type Quote = { baseUnits: string; money: Money }
type Intent =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'still_checking' }
  | { kind: 'reply'; status: WithdrawalStatus }
  | { kind: 'pinned'; status: WithdrawalStatus; quote: Quote | null }

export type WithdrawalRead = {
  latest: WithdrawalStatus | undefined
  pinned: WithdrawalStatus | undefined
}

export type WithdrawalPageStatus =
  | WithdrawalStatus
  | { state: 'sending' | 'still_checking'; jobId: null }
  | undefined

function isTerminal(status: WithdrawalStatus) {
  return (
    status.state === 'received' ||
    status.state === 'claimed_elsewhere' ||
    status.state === 'not_sent' ||
    status.state === 'unconfirmed' ||
    status.state === 'nothing_ready'
  )
}

function canRetry(status: WithdrawalStatus, latest: WithdrawalRead['latest']) {
  return (
    latest?.state === 'ready' &&
    latest.canRequest &&
    latest.address === status.address
  )
}

export function withdrawalCurrent(
  intent: Intent,
  { latest, pinned }: WithdrawalRead
): WithdrawalPageStatus {
  if (intent.kind === 'idle') return latest
  if (intent.kind === 'sending' || intent.kind === 'still_checking')
    return { state: intent.kind, jobId: null }
  if (intent.kind === 'reply') {
    return {
      ...intent.status,
      canRequest:
        intent.status.state === 'not_sent' && canRetry(intent.status, latest),
    }
  }
  const status =
    pinned &&
    (pinned.jobId === null ||
      (pinned.jobId === intent.status.jobId &&
        (!isTerminal(intent.status) || isTerminal(pinned))))
      ? pinned
      : { ...intent.status, canRequest: false }
  return status.state === 'not_sent' &&
    status.canRequest &&
    !canRetry(status, latest)
    ? { ...status, canRequest: false }
    : status
}

export function withdrawalEntry(intent: Intent, read: WithdrawalRead) {
  if (intent.kind === 'sending' || intent.kind === 'still_checking')
    return withdrawalCurrent(intent, read)
  const { latest } = read
  if (latest?.jobId || latest?.state === 'ready') return latest
  return intent.kind === 'pinned' ? withdrawalCurrent(intent, read) : latest
}

export function withdrawalReceipt(
  status: WithdrawalPageStatus,
  intent: Intent,
  formatToken: (units: string) => string
) {
  if (status?.state !== 'received' || !status.amountBaseUnits) return null
  const quote = intent.kind === 'pinned' ? intent.quote : null
  return quote?.baseUnits === status.amountBaseUnits
    ? { display: quote.money.display, spoken: quote.money.spoken }
    : { display: formatToken(status.amountBaseUnits), spoken: undefined }
}

/** One request per page client until its mutation answers. */
export function createWithdrawalStore() {
  let intent: Intent = { kind: 'idle' }
  const listeners = new Set<() => void>()
  function publish(next: Intent) {
    intent = next
    listeners.forEach((listener) => listener())
  }
  function followActive(latest: WithdrawalStatus | undefined) {
    // The unscoped backend read includes an ID only for the active job.
    if (intent.kind === 'idle' && latest?.jobId)
      publish({ kind: 'pinned', status: latest, quote: null })
  }
  return {
    getSnapshot: () => intent,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    followActive,
    witness(renderedIntent: Intent, scoped: WithdrawalRead['pinned']) {
      if (
        renderedIntent !== intent ||
        intent.kind !== 'pinned' ||
        !scoped ||
        scoped.jobId !== intent.status.jobId ||
        !isTerminal(scoped)
      )
        return
      const { status } = intent
      if (
        status.state === scoped.state &&
        status.amountBaseUnits === scoped.amountBaseUnits &&
        status.address === scoped.address
      )
        return
      publish({ ...intent, status: { ...scoped, canRequest: false } })
    },
    open(read: WithdrawalRead) {
      const entry = withdrawalEntry(intent, read)
      if (
        entry?.jobId &&
        (intent.kind !== 'pinned' || entry.jobId !== intent.status.jobId)
      )
        publish({ kind: 'pinned', status: entry, quote: null })
      else if (entry?.state === 'ready' || intent.kind === 'reply')
        publish({ kind: 'idle' })
    },
    async start(
      renderedIntent: Intent,
      shown: WithdrawalPageStatus,
      isCurrentOpening: () => boolean,
      readStatus: (jobId: WithdrawalJob | null) => WithdrawalStatus | undefined,
      earnings: EarningsView,
      send: (address: string) => Promise<WithdrawalStatus | null>
    ) {
      if (
        renderedIntent !== intent ||
        !isCurrentOpening() ||
        (shown?.state !== 'ready' && shown?.state !== 'not_sent') ||
        !shown.canRequest
      )
        return
      const latest = readStatus(null)
      const jobId = intent.kind === 'pinned' ? intent.status.jobId : null
      const status = withdrawalCurrent(intent, {
        latest,
        pinned: jobId ? readStatus(jobId) : undefined,
      })
      if (
        status?.state !== shown.state ||
        !status.canRequest ||
        !status.address ||
        status.address !== shown.address
      )
        return

      const { address, amountBaseUnits } = status
      const money = withdrawalMoney(earnings, amountBaseUnits)
      publish({ kind: 'sending' })
      const timer = setTimeout(
        () => publish({ kind: 'still_checking' }),
        SEND_CHECK_MS
      )
      try {
        const reply = await send(address)
        if (reply?.jobId) {
          const quote =
            money && amountBaseUnits && reply.address === address
              ? { money, baseUnits: amountBaseUnits }
              : null
          publish({ kind: 'pinned', status: reply, quote })
        } else {
          publish(reply ? { kind: 'reply', status: reply } : { kind: 'idle' })
        }
      } catch {
        publish({
          kind: 'reply',
          status: { ...status, state: 'not_sent', jobId: null },
        })
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export type WithdrawalStore = ReturnType<typeof createWithdrawalStore>
