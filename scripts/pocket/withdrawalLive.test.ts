import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { fakePayments } from '../../lib/payments/fake'
import { money } from '../../lib/payments/money'
import { liveSource } from '../../lib/pocket/liveSource'
import { usePocketWithdrawal } from '../../lib/pocket/withdrawalSource'
import type {
  WithdrawalJob,
  WithdrawalStatus,
} from '../../lib/pocket/withdrawal'

const { client, stored, mutate, useQuery, liveEarnings } = vi.hoisted(() => ({
  client: vi.fn(),
  stored: vi.fn(),
  mutate: vi.fn(),
  useQuery: vi.fn(),
  liveEarnings: vi.fn(),
}))

vi.mock('convex/react', () => ({
  useConvex: client,
  useConvexAuth: () => ({ isAuthenticated: true }),
  useMutation: () => mutate,
  useQuery,
}))
vi.mock('@/lib/auth/accountMove', () => ({ storedAccount: stored }))
vi.mock('@/hooks/payments/useActivity', () => ({ useActivity: vi.fn() }))
vi.mock('@/hooks/payments/useBalance', () => ({ useBalance: vi.fn() }))
vi.mock('@/hooks/profile/usePasskeyAccount', () => ({
  usePasskeyAccount: vi.fn(),
}))

const { earnings } = fakePayments('ready')
const address = 'confirmed-wallet'
const jobId = 'confirmed-job' as WithdrawalJob
const ready: WithdrawalStatus = {
  state: 'ready',
  address,
  amountBaseUnits: earnings.exact!.available,
  reason: null,
  jobId: null,
  canRequest: true,
}

function readPocket() {
  let withdrawal: ReturnType<typeof usePocketWithdrawal> = null
  function Read() {
    withdrawal = usePocketWithdrawal(liveSource, liveEarnings())
    return null
  }
  renderToString(createElement(Read))
  return withdrawal!
}

beforeEach(() => {
  vi.resetAllMocks()
  client.mockReturnValue({ bound: 'writer', retired: false })
  stored.mockReturnValue('writer')
  liveEarnings.mockReturnValue(earnings)
  mutate.mockResolvedValue({
    ...ready,
    jobId,
    state: 'sending',
    canRequest: false,
  })
  useQuery.mockImplementation((reference, args) => {
    if (getFunctionName(reference) !== 'tabWithdraw:status' || args === 'skip')
      return undefined
    return args.jobId
      ? { ...ready, jobId, state: 'received', canRequest: false }
      : ready
  })
})

it('passes the confirmed backend address and the page bound user to the mutation', async () => {
  await readPocket().start()
  expect(mutate).toHaveBeenCalledExactlyOnceWith({
    expectedUserId: 'writer',
    address,
  })
})

it.each(['moved', 'retired', 'unbound'])(
  'does not dispatch a stale action after the account is %s',
  async (kind) => {
    const { start } = readPocket()
    if (kind === 'moved') stored.mockReturnValue('someone-else')
    if (kind === 'retired') client().retired = true
    if (kind === 'unbound') client().bound = undefined
    await start()
    expect(mutate).not.toHaveBeenCalled()
  }
)

it('only the newly rendered callback can retry after a rejection', async () => {
  mutate.mockRejectedValueOnce(new Error('Mutation rejected'))
  const withdraw = readPocket().start
  await withdraw()
  await withdraw()
  expect(mutate).toHaveBeenCalledTimes(1)

  const retry = readPocket()
  expect(retry.status).toMatchObject({ state: 'not_sent', canRequest: true })
  await retry.start()
  expect(mutate).toHaveBeenCalledTimes(2)
})

it('reads the pinned job from the live source after the sheet remounts', async () => {
  await readPocket().start()
  liveEarnings.mockReturnValue({ ...earnings, available: money(300) })
  const reopened = readPocket()
  const args = useQuery.mock.calls
    .filter(
      ([reference]) => getFunctionName(reference) === 'tabWithdraw:status'
    )
    .map(([, args]) => args)
  expect(args).toContainEqual({ jobId })
  expect(reopened.status?.state).toBe('received')
  expect(reopened.receipt?.display).toBe(earnings.available?.display)
})
