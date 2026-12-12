import type { EarningsView, Money } from './types'
import { withdrawalMoney, type WithdrawalStatus } from './withdrawal'

export const SEND_CHECK_MS = 10_000

type Quote = { baseUnits: string; money: Money }
type Intent =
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

function isActive(status: WithdrawalPageStatus) {
  return status?.state === 'sending' || status?.state === 'checking'
}

export function withdrawalCurrent(
  intent: Intent | null,
  { latest, pinned }: WithdrawalRead
): WithdrawalPageStatus {
  if (!intent) return latest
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

export function withdrawalEntry(intent: Intent | null, read: WithdrawalRead) {
  const current = withdrawalCurrent(intent, read)
  if (isActive(current) || current?.state === 'still_checking') return current
  const { latest } = read
  if (!latest || latest.state === 'off' || latest.state === 'not_eligible')
    return latest
  if (intent?.kind !== 'pinned' || latest.jobId) return latest
  if (current?.state === 'not_sent' || latest.state !== 'ready') return current
  return latest
}

export function withdrawalReceipt(
  status: WithdrawalPageStatus,
  intent: Intent | null,
  formatToken: (units: string) => string
) {
  if (status?.state !== 'received' || !status.amountBaseUnits) return null
  const quote = intent?.kind === 'pinned' ? intent.quote : null
  return quote?.baseUnits === status.amountBaseUnits
    ? { display: quote.money.display, spoken: quote.money.spoken }
    : { display: formatToken(status.amountBaseUnits), spoken: undefined }
}

/** One request per page client until its mutation answers. */
export function createWithdrawalStore() {
  let intent: Intent | null = null
  const listeners = new Set<() => void>()
  function publish(next: Intent | null) {
    intent = next
    listeners.forEach((listener) => listener())
  }
  function followActive(latest: WithdrawalStatus | undefined) {
    // The unscoped backend read includes an ID only for the active job.
    if (!intent && latest?.jobId)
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
        intent?.kind === 'reply' ||
        entry?.state === 'ready' ||
        (intent?.kind === 'pinned' &&
          entry?.jobId &&
          entry.jobId !== intent.status.jobId)
      )
        publish(null)
      followActive(read.latest)
    },
    async start(
      read: WithdrawalRead,
      earnings: EarningsView,
      send: (address: string) => Promise<WithdrawalStatus | null>
    ) {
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
          publish(reply ? { kind: 'reply', status: reply } : null)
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
