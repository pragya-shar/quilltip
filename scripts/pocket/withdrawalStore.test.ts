import { expect, it, vi } from 'vitest'
import { fakePayments } from '../../lib/payments/fake'
import { formatTokenAmount, money } from '../../lib/payments/money'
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
const noAnswer = async () => undefined
const read = (latest = ready, pinned?: WithdrawalStatus): WithdrawalRead => ({
  latest,
  pinned,
})

function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it('sends once across two taps and a close and reopen while the live status is stale', async () => {
  const store = createWithdrawalStore()
  const reply = pending<WithdrawalStatus>()
  const send = vi.fn(() => reply.promise)
  const close = store.subscribe(vi.fn())
  const submitted = store.start(read(), earnings, send, noAnswer)
  await store.start(read(), earnings, send, noAnswer)
  close()

  store.open(read())
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe('sending')
  await store.start(read(), earnings, send, noAnswer)
  expect(send).toHaveBeenCalledExactlyOnceWith(address)
  reply.resolve(sending)
  await submitted
  expect(withdrawalCurrent(store.getSnapshot(), read())?.jobId).toBe(first)
})

it('recovers a new job at the confirmed address after a lost reply', async () => {
  const store = createWithdrawalStore()
  const refresh = pending<WithdrawalStatus>()
  const send = vi.fn().mockRejectedValue(new Error('No reply'))
  const reconcile = vi.fn(() => refresh.promise)
  const submitted = store.start(read(), earnings, send, reconcile)
  await vi.waitFor(() => expect(reconcile).toHaveBeenCalled())
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
    'reply_unknown'
  )
  await store.start(read(), earnings, send, noAnswer)
  expect(send).toHaveBeenCalledTimes(1)

  store.observe(sending)
  expect(withdrawalCurrent(store.getSnapshot(), read())?.jobId).toBe(first)
  refresh.resolve(ready)
  await submitted
  expect(withdrawalCurrent(store.getSnapshot(), read())?.jobId).toBe(first)
})

it('ignores jobs from another address or already known before the tap', async () => {
  const store = createWithdrawalStore()
  const earlier = { ...sending, jobId: second }
  store.observe(earlier)
  await store.start(
    read(),
    earnings,
    async () => {
      throw new Error('No reply')
    },
    async () => ({ ...sending, address: 'other-wallet' })
  )
  store.observe(earlier)
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
    'reply_unknown'
  )
  store.observe(sending)
  expect(withdrawalCurrent(store.getSnapshot(), read())?.jobId).toBe(first)
})

it('clears an unknown reply when a fresh status definitively shows no job', async () => {
  const store = createWithdrawalStore()
  const refresh = pending<WithdrawalStatus>()
  const confirm = vi.fn(() => refresh.promise)
  const sent = store.start(
    read(),
    earnings,
    async () => {
      throw new Error('No reply')
    },
    confirm
  )
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled())
  store.observe(ready)
  expect(withdrawalCurrent(store.getSnapshot(), read())?.state).toBe(
    'reply_unknown'
  )
  refresh.resolve(ready)
  await sent
  expect(withdrawalCurrent(store.getSnapshot(), read())).toBe(ready)
})

it('returns to the live status after a reply without a job', async () => {
  const store = createWithdrawalStore()
  await store.start(
    read(),
    earnings,
    async () => ({ ...ready, state: 'off', canRequest: false }),
    noAnswer
  )
  expect(withdrawalCurrent(store.getSnapshot(), read())).toBe(ready)
})

it('retries a confirmed failure once its pinned status permits it', async () => {
  const store = createWithdrawalStore()
  const failed: WithdrawalStatus = {
    ...sending,
    state: 'not_sent',
    canRequest: true,
  }
  const send = vi
    .fn()
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce({
      ...sending,
      jobId: second,
    })
  await store.start(read(), earnings, send, noAnswer)
  // The mutation reply alone cannot authorize another send.
  await store.start(read(), earnings, send, noAnswer)
  expect(withdrawalCurrent(store.getSnapshot(), read())).toMatchObject({
    state: 'not_sent',
    canRequest: false,
  })
  await store.start(
    read(failed, { ...failed, canRequest: false }),
    earnings,
    send,
    noAnswer
  )
  expect(send).toHaveBeenCalledTimes(1)
  await store.start(read(failed, failed), earnings, send, noAnswer)
  expect(send).toHaveBeenCalledTimes(2)
  expect(
    withdrawalCurrent(store.getSnapshot(), read(failed, failed))?.jobId
  ).toBe(second)
})

it('retains the confirmed quote and uses exact XLM for a different indexed amount', async () => {
  const store = createWithdrawalStore()
  await store.start(read(), earnings, async () => sending, noAnswer)
  const received = { ...sending, state: 'received' as const }
  const refill = { ...ready, amountBaseUnits: '10000000' }
  const changed = { ...earnings, available: money(300) }
  const status = withdrawalCurrent(store.getSnapshot(), read(refill, received))
  expect(
    withdrawalReceipt(status, store.getSnapshot(), formatTokenAmount)?.display
  ).toBe(earnings.available?.display)
  expect(changed.available.display).not.toBe(earnings.available?.display)
  expect(withdrawalEntry(store.getSnapshot(), read(refill, received))).toBe(
    refill
  )
  const actual = { ...received, amountBaseUnits: '10000000' }
  expect(
    withdrawalReceipt(actual, store.getSnapshot(), formatTokenAmount)?.display
  ).toBe('1 XLM')
})
