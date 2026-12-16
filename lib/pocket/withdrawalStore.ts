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
  | {
      kind: 'pinned'
      status: WithdrawalStatus
      quote: Quote | null
      availableAtDispatch?: string | null
    }

export type WithdrawalRead = {
  latest: WithdrawalStatus | undefined
  pinned: WithdrawalStatus | undefined
  walletAddress: string | null | undefined
  available?: string | null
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

function liveStatus({ latest, walletAddress }: WithdrawalRead) {
  if (latest?.jobId && isTerminal(latest) && latest.address !== walletAddress)
    return undefined
  return latest
}

function canRetry(status: WithdrawalStatus, latest: WithdrawalRead['latest']) {
  return (
    latest?.state === 'ready' &&
    latest.canRequest &&
    latest.address === status.address
  )
}

export function availableEarnings(earnings: EarningsView) {
  if (earnings.status === 'ready')
    return earnings.exact?.available ?? earnings.available?.display ?? null
}

export function withdrawalUpdating(
  intent: Intent,
  status: WithdrawalPageStatus,
  available: WithdrawalRead['available']
) {
  return (
    intent.kind === 'pinned' &&
    (status?.state === 'received' || status?.state === 'claimed_elsewhere') &&
    status.jobId === intent.status.jobId &&
    intent.availableAtDispatch !== undefined &&
    (available === undefined || available === intent.availableAtDispatch)
  )
}

export function withdrawalCurrent(
  intent: Intent,
  read: WithdrawalRead
): WithdrawalPageStatus {
  const { pinned, walletAddress } = read
  const latest = liveStatus(read)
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
  if (intent.status.address !== walletAddress && isTerminal(intent.status))
    return latest
  const status =
    pinned &&
    (pinned.jobId === null ||
      (pinned.jobId === intent.status.jobId &&
        pinned.address === intent.status.address &&
        (!isTerminal(intent.status) || isTerminal(pinned))))
      ? pinned
      : { ...intent.status, canRequest: false }
  if (isTerminal(status) && status.address !== walletAddress) return latest
  return status.state === 'not_sent' &&
    status.canRequest &&
    !canRetry(status, latest)
    ? { ...status, canRequest: false }
    : status
}

export function withdrawalEntry(intent: Intent, read: WithdrawalRead) {
  const current = withdrawalCurrent(intent, read)
  if (intent.kind === 'sending' || intent.kind === 'still_checking')
    return current
  if (withdrawalUpdating(intent, current, read.available)) return current
  const latest = liveStatus(read)
  if (latest?.jobId || latest?.state === 'ready') return latest
  return intent.kind === 'pinned' ? current : latest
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
  function followActive(read: WithdrawalRead) {
    // The unscoped backend read includes an ID only for the active job.
    const latest = liveStatus(read)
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
    witness(
      renderedIntent: Intent,
      { pinned: scoped, walletAddress, available }: WithdrawalRead
    ) {
      if (renderedIntent !== intent || intent.kind !== 'pinned') return
      const { status } = intent
      const terminal =
        scoped?.jobId === status.jobId &&
        scoped.address === status.address &&
        isTerminal(scoped)
          ? scoped
          : undefined
      if (
        (terminal || isTerminal(status)) &&
        walletAddress !== undefined &&
        walletAddress !== status.address
      ) {
        publish({ kind: 'idle' })
        return
      }
      const observed =
        terminal &&
        (status.state !== terminal.state ||
          status.amountBaseUnits !== terminal.amountBaseUnits)
      const availableChanged =
        intent.availableAtDispatch !== undefined &&
        available !== undefined &&
        available !== intent.availableAtDispatch
      if (observed || availableChanged)
        publish({
          ...intent,
          status: observed ? { ...terminal, canRequest: false } : status,
          availableAtDispatch: availableChanged
            ? undefined
            : intent.availableAtDispatch,
        })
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
        walletAddress: latest?.address,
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
      const availableAtDispatch = availableEarnings(earnings)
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
          publish({ kind: 'pinned', status: reply, quote, availableAtDispatch })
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
