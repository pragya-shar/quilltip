import { expect, it, vi } from 'vitest'
import { fakePayments } from '../../lib/payments/fake'
import { formatTokenAmount } from '../../lib/payments/money'
import {
  createWithdrawalStore,
  withdrawalCurrent,
  withdrawalEntry,
  withdrawalReceipt,
  withdrawalUpdating,
  type WithdrawalRead,
  type WithdrawalStore,
} from '../../lib/pocket/withdrawalStore'
import type {
  WithdrawalJob,
  WithdrawalStatus,
} from '../../lib/pocket/withdrawal'

const { earnings } = fakePayments('ready')
const address = 'confirmed-wallet'
const first = 'first-withdrawal' as WithdrawalJob
const second = 'second-withdrawal' as WithdrawalJob
const ready: WithdrawalStatus = {
  state: 'ready',
  address,
  amountBaseUnits: earnings.exact!.available,
  reason: null,
  jobId: null,
  canRequest: true,
}
const sending: WithdrawalStatus = {
  ...ready,
  state: 'sending',
  canRequest: false,
  jobId: first,
}
const received: WithdrawalStatus = { ...sending, state: 'received' }
const off: WithdrawalStatus = { ...ready, state: 'off', canRequest: false }
const ineligible: WithdrawalStatus = { ...off, state: 'not_eligible' }
const nothingReady: WithdrawalStatus = { ...off, state: 'nothing_ready' }
const failed: WithdrawalStatus = {
  ...sending,
  state: 'not_sent',
  canRequest: true,
}
const read = (latest = ready, pinned?: WithdrawalStatus): WithdrawalRead => ({
  latest,
  pinned,
  walletAddress: address,
  available: earnings.exact!.available,
})
function action(
  store: WithdrawalStore,
  currentRead: () => WithdrawalRead,
  send: (address: string) => Promise<WithdrawalStatus | null>,
  isCurrentOpening = () => true
) {
  const intent = store.getSnapshot()
  const shown = withdrawalCurrent(intent, currentRead())
  return () =>
    store.start(
      intent,
      shown,
      isCurrentOpening,
      (jobId) => (jobId ? currentRead().pinned : currentRead().latest),
      earnings,
      send
    )
}

const start = (
  store: WithdrawalStore,
  snapshot: WithdrawalRead,
  send: (address: string) => Promise<WithdrawalStatus | null>
) => action(store, () => snapshot, send)()

it('keeps one send across reopen and past ten seconds, then follows only its reply', async () => {
  vi.useFakeTimers()
  try {
    const store = createWithdrawalStore()
    let resolve!: (value: WithdrawalStatus) => void
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<WithdrawalStatus>((done) => {
            resolve = done
          })
      )
      .mockResolvedValue(sending)
    const tap = action(store, read, send)
    const submitted = tap()
    await tap()
    expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
      'sending'
    )

    await vi.advanceTimersByTimeAsync(9_999)
    expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
      'sending'
    )
    await vi.advanceTimersByTimeAsync(1)
    store.followActive(
      read({ ...sending, jobId: second, address: 'other-wallet' })
    )
    store.followActive(read(received))
    store.open(read(off))
    await start(store, read(), send)
    expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
      'still_checking'
    )
    expect(withdrawalEntry(store.getSnapshot(), read(off))?.state).toBe(
      'still_checking'
    )
    expect(send).toHaveBeenCalledExactlyOnceWith(address)

    resolve(sending)
    await submitted
    expect(
      withdrawalCurrent(
        store.getSnapshot(),
        read(ready, { ...received, jobId: second })
      )
    ).toMatchObject({ jobId: first, state: 'sending' })
    expect(withdrawalCurrent(store.getSnapshot(), read(ready, received))).toBe(
      received
    )
  } finally {
    vi.useRealTimers()
  }
})

it('shows a no-job reply in the sheet and uses the live status on entry', async () => {
  const store = createWithdrawalStore()
  const send = vi.fn().mockResolvedValueOnce(off).mockResolvedValueOnce(sending)
  await start(store, read(), send)
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe('off')
  expect(withdrawalEntry(store.getSnapshot(), read(nothingReady))).toBe(
    nothingReady
  )
  store.open(read(nothingReady))
  expect(withdrawalCurrent(store.getSnapshot(), read(nothingReady))).toBe(
    nothingReady
  )
  await start(store, read(), send)
  expect(send).toHaveBeenCalledTimes(2)
})

it('reports a rejected mutation as not sent and retries only a confirmed wallet', async () => {
  const store = createWithdrawalStore()
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('Mutation rejected'))
    .mockResolvedValue(sending)
  await start(store, read(), send)
  expect(withdrawalCurrent(store.getSnapshot(), read())).toMatchObject({
    state: 'not_sent',
    canRequest: true,
    jobId: null,
  })
  await start(store, read({ ...ready, address: 'new-wallet' }), send)
  await start(store, read(off), send)
  expect(send).toHaveBeenCalledTimes(1)
  await start(store, read(), send)
  expect(send).toHaveBeenCalledTimes(2)
})

it('shows the active job on entry ahead of an older pin', () => {
  const store = createWithdrawalStore()
  store.followActive(read(sending))
  const active = { ...sending, jobId: second }
  const reads = read(active, received)
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(received)
  expect(withdrawalEntry(store.getSnapshot(), reads)).toBe(active)
  store.open(reads)
  expect(
    withdrawalCurrent(store.getSnapshot(), read(ready, received))
  ).toMatchObject({ state: 'sending', jobId: second })
})

it.each([
  ['released Checking', { ...sending, state: 'checking' }, ready],
  [
    'Not sent after a wallet relink',
    { ...sending, state: 'not_sent' },
    { ...ready, address: 'new-wallet' },
  ],
] as const)('shows live Ready on entry after %s', (_name, old, live) => {
  const store = createWithdrawalStore()
  store.followActive(read(sending))
  const reads = read(live, old)
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(old)
  expect(withdrawalEntry(store.getSnapshot(), reads)).toBe(live)
  store.open(reads)
  expect(store.getSnapshot().kind).toBe('idle')
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(live)
})

it.each([off, ineligible])(
  'keeps the pinned outcome on entry when the live state is $state',
  (latest) => {
    const store = createWithdrawalStore()
    store.followActive(read(sending))
    const reads = read(latest, received)
    const pin = store.getSnapshot()
    expect(withdrawalEntry(pin, reads)).toBe(received)
    store.open(reads)
    expect(store.getSnapshot()).toBe(pin)
    expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(received)
  }
)

it('uses the live status when there is no active job, Ready, or pin', () => {
  const store = createWithdrawalStore()
  expect(withdrawalEntry(store.getSnapshot(), read(off, received))).toBe(off)
  store.open(read(off, received))
  expect(store.getSnapshot().kind).toBe('idle')
  expect(withdrawalCurrent(store.getSnapshot(), read(off))).toBe(off)
})

it('rejects the original Withdraw callback after a rejection or another open', async () => {
  const store = createWithdrawalStore()
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('Rejected'))
    .mockResolvedValue(sending)
  const withdraw = action(store, read, send)
  await withdraw()
  await withdraw()
  expect(send).toHaveBeenCalledTimes(1)
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe('not_sent')

  store.open(read())
  await withdraw()
  expect(send).toHaveBeenCalledTimes(1)
  await start(store, read(), send)
  expect(send).toHaveBeenCalledTimes(2)
})

it('requires pinned permission to retry and suppresses it on switch-off', async () => {
  const store = createWithdrawalStore()
  const send = vi
    .fn()
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(sending)
  await start(store, read(), send)
  await start(store, read(), send)
  await start(store, read(off, failed), send)
  expect(send).toHaveBeenCalledTimes(1)
  await start(store, read(ready, failed), send)
  expect(send).toHaveBeenCalledTimes(2)
})

it('keeps the last terminal observation and its amount through a scoped read gap', () => {
  const store = createWithdrawalStore()
  store.followActive(read(sending))
  store.witness(
    store.getSnapshot(),
    read(nothingReady, {
      ...received,
      amountBaseUnits: '10000000',
    })
  )
  const last = { ...received, amountBaseUnits: '20000000' }
  store.witness(store.getSnapshot(), read(nothingReady, last))
  const intent = store.getSnapshot()
  const status = withdrawalCurrent(intent, read(nothingReady))
  expect(status).toEqual(last)
  expect(withdrawalReceipt(status, intent, formatTokenAmount)?.display).toBe(
    '2 XLM'
  )
  expect(withdrawalCurrent(intent, read(nothingReady, sending))).toEqual(last)
})

it('ignores a terminal observation from a different job or a previous intent', () => {
  const store = createWithdrawalStore()
  const prior = store.getSnapshot()
  store.followActive(read(sending))
  store.witness(prior, read(nothingReady, received))
  store.witness(
    store.getSnapshot(),
    read(nothingReady, { ...received, jobId: second })
  )
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe('sending')
})

it('keeps Not sent through a scoped read gap and waits for current retry permission', async () => {
  const store = createWithdrawalStore()
  store.followActive(read(sending))
  store.witness(store.getSnapshot(), read(ready, failed))
  const send = vi.fn().mockResolvedValue(sending)
  expect(withdrawalCurrent(store.getSnapshot(), read())).toMatchObject({
    state: 'not_sent',
    canRequest: false,
  })
  await start(store, read(), send)
  expect(send).not.toHaveBeenCalled()
  await start(store, read(ready, failed), send)
  expect(send).toHaveBeenCalledExactlyOnceWith(address)
})

it('does not dispatch a saved Ready action after live Off or a wallet change', async () => {
  const store = createWithdrawalStore()
  let current = read()
  const send = vi.fn().mockResolvedValue(sending)
  const withdraw = action(store, () => current, send)
  current = read(off)
  await withdraw()
  current = read({ ...ready, canRequest: false })
  await withdraw()
  current = read({ ...ready, address: 'new-wallet' })
  await withdraw()
  expect(send).not.toHaveBeenCalled()
  await start(store, current, send)
  expect(send).toHaveBeenCalledExactlyOnceWith('new-wallet')
})

it('does not dispatch a saved Try again after permission is withdrawn', async () => {
  const store = createWithdrawalStore()
  store.followActive(read(sending))
  let current = read(ready, failed)
  const send = vi.fn().mockResolvedValue(sending)
  const retry = action(store, () => current, send)
  current = read(ready, { ...failed, canRequest: false })
  await retry()
  expect(send).not.toHaveBeenCalled()
  current = read(ready, failed)
  await retry()
  expect(send).toHaveBeenCalledExactlyOnceWith(address)
})

it('does not dispatch a callback from a closed sheet even when the same pin reopens', async () => {
  const store = createWithdrawalStore()
  store.followActive(read(sending))
  let current = read(ready, failed)
  const send = vi.fn().mockResolvedValue(sending)
  let opening: number | null = 1
  const retryReads = () => current
  const oldRetry = action(store, retryReads, send, () => opening === 1)
  opening = null
  await oldRetry()
  opening = 2
  current = read(nothingReady, failed)
  store.open(current)
  current = read(ready, failed)
  await oldRetry()
  expect(send).not.toHaveBeenCalled()
  await action(store, retryReads, send, () => opening === 2)()
  expect(send).toHaveBeenCalledExactlyOnceWith(address)
})

it('drops a saved terminal result when the linked wallet changes through a read gap', () => {
  const store = createWithdrawalStore()
  store.followActive(read(sending))
  store.witness(store.getSnapshot(), read(nothingReady, received))
  const relinked = {
    ...read({ ...ready, address: 'new-wallet' }),
    walletAddress: 'new-wallet',
  }
  expect(withdrawalCurrent(store.getSnapshot(), relinked)).toBe(relinked.latest)
  expect(
    withdrawalCurrent(store.getSnapshot(), { ...relinked, pinned: received })
  ).toBe(relinked.latest)
  store.witness(store.getSnapshot(), relinked)
  const oldLiveJob = { ...relinked, latest: received }
  store.followActive(oldLiveJob)
  expect(withdrawalEntry(store.getSnapshot(), oldLiveJob)).toBeUndefined()
  expect(withdrawalEntry(store.getSnapshot(), read(nothingReady))).toBe(
    nothingReady
  )
})

it.each(['received', 'claimed_elsewhere'] as const)(
  'keeps the %s outcome available until the available earnings change',
  async (state) => {
    const store = createWithdrawalStore()
    const terminal = { ...received, state }
    await start(store, read(), async () => sending)
    const unchanged = read(ready, terminal)
    store.witness(store.getSnapshot(), unchanged)
    const gap = read()
    expect(withdrawalEntry(store.getSnapshot(), gap)).toMatchObject({ state })
    expect(withdrawalUpdating(store.getSnapshot(), terminal, undefined)).toBe(
      true
    )
    store.open(gap)
    expect(withdrawalEntry(store.getSnapshot(), gap)).toMatchObject({ state })

    const changed = { ...gap, available: '0' }
    expect(withdrawalEntry(store.getSnapshot(), changed)).toBe(ready)
    store.witness(store.getSnapshot(), changed)
    expect(withdrawalEntry(store.getSnapshot(), gap)).toBe(ready)
    expect(withdrawalCurrent(store.getSnapshot(), gap)?.state).toBe(state)
  }
)

it('keeps the quote for equal base units and otherwise shows exact XLM', async () => {
  const store = createWithdrawalStore()
  await start(store, read(), async () => sending)
  expect(
    withdrawalReceipt(received, store.getSnapshot(), formatTokenAmount)?.display
  ).toBe(earnings.available?.display)
  expect(
    withdrawalReceipt(
      { ...received, amountBaseUnits: '10000000' },
      store.getSnapshot(),
      formatTokenAmount
    )?.display
  ).toBe('1 XLM')
})
