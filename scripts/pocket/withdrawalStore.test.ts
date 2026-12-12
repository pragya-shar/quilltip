import { expect, it, vi } from 'vitest'
import { fakePayments } from '../../lib/payments/fake'
import { formatTokenAmount } from '../../lib/payments/money'
import {
  createWithdrawalStore,
  withdrawalCurrent,
  withdrawalEntry,
  withdrawalReceipt,
  type WithdrawalRead,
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
const read = (latest = ready, pinned?: WithdrawalStatus): WithdrawalRead => ({
  latest,
  pinned,
})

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
    const submitted = store.start(read(), earnings, send)
    await store.start(read(), earnings, send)
    expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
      'sending'
    )

    await vi.advanceTimersByTimeAsync(9_999)
    expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
      'sending'
    )
    await vi.advanceTimersByTimeAsync(1)
    store.followActive({ ...sending, jobId: second, address: 'other-wallet' })
    store.followActive(received)
    store.open(read(off))
    await store.start(read(), earnings, send)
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
  await store.start(read(), earnings, send)
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe('off')
  expect(withdrawalEntry(store.getSnapshot(), read())).toBe(ready)
  store.open(read())
  await store.start(read(), earnings, send)
  expect(send).toHaveBeenCalledTimes(2)
})

it('reports a rejected mutation as not sent and retries only a confirmed wallet', async () => {
  const store = createWithdrawalStore()
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('Mutation rejected'))
    .mockResolvedValue(sending)
  await store.start(read(), earnings, send)
  expect(withdrawalCurrent(store.getSnapshot(), read())).toMatchObject({
    state: 'not_sent',
    canRequest: true,
    jobId: null,
  })
  await store.start(read({ ...ready, address: 'new-wallet' }), earnings, send)
  await store.start(read(off), earnings, send)
  expect(send).toHaveBeenCalledTimes(1)
  await store.start(read(), earnings, send)
  expect(send).toHaveBeenCalledTimes(2)
})

it('follows an active job on read or open and keeps unrelated pinned data out of live status', () => {
  const store = createWithdrawalStore()
  store.followActive(ready)
  store.open(read(ready, received))
  expect(store.getSnapshot()).toBeNull()
  expect(withdrawalCurrent(store.getSnapshot(), read(ready, received))).toBe(
    ready
  )
  store.followActive({ ...sending, state: 'checking' })
  expect(withdrawalCurrent(store.getSnapshot(), read())?.jobId).toBe(first)
  const opened = createWithdrawalStore()
  opened.open(read(sending))
  expect(withdrawalEntry(opened.getSnapshot(), read())?.jobId).toBe(first)
})

it('requires pinned permission to retry and keeps a receipt through switch-off', async () => {
  const store = createWithdrawalStore()
  const failed: WithdrawalStatus = {
    ...sending,
    state: 'not_sent',
    canRequest: true,
  }
  const send = vi
    .fn()
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(sending)
  await store.start(read(), earnings, send)
  await store.start(read(), earnings, send)
  await store.start(read(off, failed), earnings, send)
  expect(send).toHaveBeenCalledTimes(1)
  await store.start(read(ready, failed), earnings, send)
  expect(send).toHaveBeenCalledTimes(2)
  expect(withdrawalEntry(store.getSnapshot(), read(off, received))).toBe(off)
  expect(withdrawalCurrent(store.getSnapshot(), read(off, received))).toBe(
    received
  )
})

it('keeps the quote for equal base units and otherwise shows exact XLM', async () => {
  const store = createWithdrawalStore()
  await store.start(read(), earnings, async () => sending)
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
