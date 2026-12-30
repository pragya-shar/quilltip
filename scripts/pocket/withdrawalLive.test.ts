// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { PrivateView, type Visibility } from '../../lib/auth/privateView'
import { fakePayments } from '../../lib/payments/fake'
import { money } from '../../lib/payments/money'
import { liveSource } from '../../lib/pocket/liveSource'
import { usePocketWithdrawal } from '../../lib/pocket/withdrawalSource'
import { PocketSourceContext } from '../../lib/pocket/source'
import { EarningsSection } from '../../components/pocket/EarningsSection'
import { SheetLayer } from '../../shell/SheetLayer'
import { sheetStack } from '../../shell/sheetStack'
import { useSheets } from '../../shell/useSheets'
import { preloadSheet } from '../../shell/sheets/loadSheet'
import type {
  WithdrawalJob,
  WithdrawalStatus,
} from '../../lib/pocket/withdrawal'

const {
  client,
  stored,
  mutate,
  useQuery,
  liveEarnings,
  readStatus,
  captureRetry,
} = vi.hoisted(() => ({
  client: vi.fn(),
  stored: vi.fn(),
  mutate: vi.fn(),
  useQuery: vi.fn(),
  liveEarnings: vi.fn(),
  readStatus: vi.fn(),
  captureRetry: vi.fn<(callback: () => void) => void>(),
}))

vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvex: client,
    useConvexAuth: () => ({ isAuthenticated: true }),
    useMutation: () => mutate,
    useQuery,
  })
)
vi.mock('@/lib/auth/accountMove', () => ({ storedAccount: stored }))
vi.mock('../../components/pocket/pocket.css', () => ({}))
vi.mock('../../components/pocket/money/addMoney.css', () => ({}))
vi.mock('../../components/pocket/money/claim.css', () => ({}))
vi.mock('@/hooks/payments/useActivity', () => ({ useActivity: vi.fn() }))
vi.mock('@/hooks/payments/useBalance', () => ({ useBalance: vi.fn() }))
vi.mock('@/hooks/payments/useEarnings', () => ({ useEarnings: liveEarnings }))
vi.mock('@/hooks/profile/usePasskeyAccount', () => ({
  usePasskeyAccount: vi.fn(),
}))
vi.mock('@/system/components/Button', async (importOriginal) => {
  const { Button } =
    await importOriginal<typeof import('@/system/components/Button')>()
  return {
    Button(props: React.ComponentProps<typeof Button>) {
      if (props.children === 'Try again' && props.onClick)
        captureRetry(props.onClick as () => void)
      return createElement(Button, props)
    },
  }
})

const { earnings, writerActivity: received } = fakePayments('ready')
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

function readPocket(visibility: Visibility = 'current') {
  let withdrawal: ReturnType<typeof usePocketWithdrawal> = null
  function Read() {
    withdrawal = usePocketWithdrawal(liveSource, liveEarnings())
    return null
  }
  renderToString(
    createElement(
      PrivateView.Provider,
      { value: visibility },
      createElement(Read)
    )
  )
  return withdrawal!
}

const currentOpening = () => true

beforeEach(() => {
  vi.resetAllMocks()
  client.mockReturnValue({
    bound: 'writer',
    retired: false,
    watchQuery: (reference: unknown, args: { jobId?: WithdrawalJob }) => ({
      // The read's answers come through useQuery here.
      onUpdate: () => () => {},
      localQueryResult: () => readStatus(reference, args),
    }),
  })
  stored.mockReturnValue('writer')
  liveEarnings.mockReturnValue(earnings)
  mutate.mockResolvedValue({
    ...ready,
    jobId,
    state: 'sending',
    canRequest: false,
  })
  readStatus.mockImplementation((reference, args) => {
    if (args === 'skip') return undefined
    if (getFunctionName(reference) === 'earnings:mine')
      return { writerAddress: address }
    if (getFunctionName(reference) !== 'tabWithdraw:status') return undefined
    return args.jobId
      ? { ...ready, jobId, state: 'received', canRequest: false }
      : ready
  })
  useQuery.mockImplementation((reference, args) => readStatus(reference, args))
})

it.each(['checking', 'signed-out'] as const)(
  'withholds a previously ready withdrawal when the session is %s',
  (visibility) => {
    expect(readPocket().walletNow?.()).toBe(address)
    useQuery.mockClear()
    expect(readPocket(visibility)).toBeNull()
    expect(useQuery).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
  }
)

it('passes the confirmed backend address and the page bound user to the mutation', async () => {
  await readPocket().start(currentOpening)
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
    await start(currentOpening)
    expect(mutate).not.toHaveBeenCalled()
  }
)

it('checks the current live read before dispatch even if the sheet has not rerendered', async () => {
  const { start } = readPocket()
  readStatus.mockReturnValue({ ...ready, state: 'off', canRequest: false })
  await start(currentOpening)
  expect(mutate).not.toHaveBeenCalled()
})

it('only the newly rendered callback can retry after a rejection', async () => {
  mutate.mockRejectedValueOnce(new Error('Mutation rejected'))
  const withdraw = readPocket().start
  await withdraw(currentOpening)
  await withdraw(currentOpening)
  expect(mutate).toHaveBeenCalledTimes(1)

  const retry = readPocket()
  expect(retry.status).toMatchObject({ state: 'not_sent', canRequest: true })
  await retry.start(currentOpening)
  expect(mutate).toHaveBeenCalledTimes(2)
})

it('reads the pinned job from the live source after the sheet remounts', async () => {
  await readPocket().start(currentOpening)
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

it('retains the mounted receipt on reopen and only dispatches a current scoped retry', async () => {
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previousEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const secondJob = 'retryable-job' as WithdrawalJob
  const sending = { ...ready, jobId, state: 'sending' } as const
  const nothingReady = {
    ...ready,
    state: 'nothing_ready',
    canRequest: false,
  } as const
  let latest: WithdrawalStatus = ready
  const scoped = new Map<WithdrawalJob, WithdrawalStatus>()
  readStatus.mockImplementation((reference, args) => {
    if (args === 'skip') return undefined
    switch (getFunctionName(reference)) {
      case 'earnings:mine':
        return { writerAddress: address }
      case 'tabWithdraw:status':
        return args.jobId ? scoped.get(args.jobId) : latest
    }
  })
  mutate
    .mockResolvedValueOnce(sending)
    .mockResolvedValue({ ...sending, jobId: secondJob })

  function Surface() {
    const entries = useSheets()
    return createElement(
      PocketSourceContext.Provider,
      { value: liveSource },
      createElement(EarningsSection, {
        earnings: liveEarnings(),
        received,
        headingLevel: 2,
      }),
      createElement(SheetLayer, { entries, wide: false })
    )
  }
  const draw = () => act(async () => root.render(createElement(Surface)))
  const button = (node: ParentNode, name: string | RegExp) =>
    Array.from(node.querySelectorAll('button')).find(({ textContent }) =>
      typeof name === 'string'
        ? textContent?.trim() === name
        : name.test(textContent?.trim() ?? '')
    )
  const dialog = () => host.querySelector('dialog[open]:not([inert])')!
  async function press(node: ParentNode, name: string | RegExp) {
    const control = button(node, name)
    expect(control).toBeDefined()
    await act(async () => control!.click())
  }
  const close = () => act(async () => sheetStack.close('withdraw'))

  await preloadSheet('withdraw')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await draw()
    await press(host, /^Withdraw /)
    await press(dialog(), 'Withdraw')
    latest = nothingReady
    scoped.set(jobId, { ...sending, state: 'received', canRequest: false })
    await draw()
    const receipt = 'Received. $0.6825 is in your wallet.'
    expect(dialog().textContent).toContain(receipt)
    scoped.delete(jobId)
    await draw()
    expect(dialog().textContent).toContain(receipt)
    await press(dialog(), 'Done')
    await press(host, 'View withdrawal')
    expect(dialog().textContent).toContain(receipt)
    expect(mutate).toHaveBeenCalledTimes(1)
    await close()

    latest = ready
    liveEarnings.mockReturnValue({
      ...earnings,
      exact: { ...earnings.exact!, available: '10000000' },
    })
    await draw()
    await press(host, /^Withdraw /)
    await press(dialog(), 'Withdraw')
    const failed = { ...sending, jobId: secondJob, state: 'not_sent' } as const
    scoped.set(secondJob, failed)
    await draw()
    expect(button(dialog(), 'Try again')).toBeDefined()
    scoped.delete(secondJob)
    await draw()
    expect(button(dialog(), 'Try again')).toBeUndefined()
    expect(button(dialog(), 'Done')).toBeDefined()
    scoped.set(secondJob, failed)
    await draw()
    const savedRetry = captureRetry.mock.lastCall![0]
    await close()
    await act(async () => savedRetry())
    expect(mutate).toHaveBeenCalledTimes(2)

    latest = nothingReady
    await draw()
    await press(host, 'View withdrawal')
    latest = ready
    await draw()
    await act(async () => savedRetry())
    expect(mutate).toHaveBeenCalledTimes(2)
    await press(dialog(), 'Try again')
    expect(mutate).toHaveBeenCalledTimes(3)
    expect(mutate).toHaveBeenLastCalledWith({
      expectedUserId: 'writer',
      address,
    })
  } finally {
    await act(async () => {
      root.unmount()
      sheetStack.closeAll()
      await vi.runOnlyPendingTimersAsync()
    })
    vi.useRealTimers()
    host.remove()
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousEnvironment
  }
})
