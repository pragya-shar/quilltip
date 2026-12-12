import { expect, it, vi } from 'vitest'
import { fakePayments } from '../../lib/payments/fake'
import { formatTokenAmount } from '../../lib/payments/money'
import {
  createWithdrawalStore,
  withdrawalCurrent,
  withdrawalEntry,
  withdrawalReceipt,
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
const read = (latest = ready, pinned?: WithdrawalStatus): WithdrawalRead => ({
  latest,
  pinned,
})
const start = (
  store: WithdrawalStore,
  read: WithdrawalRead,
  send: (address: string) => Promise<WithdrawalStatus | null>
) => store.start(store.getSnapshot(), read, earnings, send)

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
    const rendered = store.getSnapshot()
    const tap = () => store.start(rendered, read(), earnings, send)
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
    store.followActive({ ...sending, jobId: second, address: 'other-wallet' })
    store.followActive(received)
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
  expect(withdrawalEntry(store.getSnapshot(), read())).toBe(ready)
  store.open(read())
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
  store.followActive(sending)
  const active = { ...sending, jobId: second }
  const reads = read(active, received)
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(received)
  expect(withdrawalEntry(store.getSnapshot(), reads)).toBe(active)
  store.open(reads)
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toMatchObject({
    state: 'sending',
    jobId: second,
  })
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
  store.followActive(sending)
  const reads = read(live, old)
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(old)
  expect(withdrawalEntry(store.getSnapshot(), reads)).toBe(live)
  store.open(reads)
  expect(store.getSnapshot().kind).toBe('idle')
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(live)
})

it('keeps the pinned outcome on entry when there is no active job or Ready', () => {
  const store = createWithdrawalStore()
  store.followActive(sending)
  const reads = read(off, received)
  const pin = store.getSnapshot()
  expect(withdrawalEntry(pin, reads)).toBe(received)
  store.open(reads)
  expect(store.getSnapshot()).toBe(pin)
  expect(withdrawalCurrent(store.getSnapshot(), reads)).toBe(received)
})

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
  const rendered = store.getSnapshot()
  const withdraw = () => store.start(rendered, read(), earnings, send)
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
  const failed: WithdrawalStatus = {
    ...sending,
    state: 'not_sent',
    canRequest: true,
  }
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
