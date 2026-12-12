import type { EarningsView, Money } from './types'
import { withdrawalMoney, type WithdrawalStatus } from './withdrawal'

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
        intent.status.state === 'not_sent' &&
        latest?.state === 'ready' &&
        latest.canRequest &&
        latest.address === intent.status.address,
    }
  }
  const status =
    pinned && (pinned.jobId === intent.status.jobId || pinned.jobId === null)
      ? pinned
      : { ...intent.status, canRequest: false }
  return status.state === 'not_sent' &&
    (latest?.state === 'off' || latest?.state === 'not_eligible')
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
      read: WithdrawalRead,
      earnings: EarningsView,
      send: (address: string) => Promise<WithdrawalStatus | null>
    ) {
      if (renderedIntent !== intent) return
      const status = withdrawalCurrent(intent, read)
      if (
        (status?.state !== 'ready' && status?.state !== 'not_sent') ||
        !status.canRequest ||
        !status.address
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
