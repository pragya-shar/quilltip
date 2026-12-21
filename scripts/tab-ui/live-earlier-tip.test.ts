import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { getFunctionName } from 'convex/server'
import { expect, it, vi } from 'vitest'
import { useLiveTabServices } from '../../hooks/tab/useLiveTabServices'

const query = vi.hoisted(() => vi.fn())
vi.mock('convex/react', () => ({
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === 'tabs:checkTipRequests' ? query : vi.fn(),
}))
vi.mock('../../components/providers/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../../components/providers/WalletProvider', () => ({
  useWallet: vi.fn(),
}))
vi.mock('../../lib/convex/useSteadyQuery', () => ({ useSteadyQuery: vi.fn() }))

it('maps the live earlier tip answer only for the press being watched', async () => {
  let check!: ReturnType<typeof useLiveTabServices>['checkEarlierTip']
  function Probe() {
    check = useLiveTabServices().checkEarlierTip
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  const read = (answer?: object) => {
    query.mockResolvedValueOnce(
      answer ? [{ requestId: 'original', ...answer }] : []
    )
    return check('original')
  }
  expect(await read({ state: 'closed', mayRefresh: true })).toBe('open')
  expect(query).toHaveBeenCalledWith({ requestIds: ['original'] })
  expect(await read({ state: 'closed', replacedByRequestId: 'fresh' })).toEqual(
    {
      replacedByRequestId: 'fresh',
    }
  )
  expect(await read({ state: 'closed' })).toBe('closed')
  expect(await read({ state: 'open' })).toBe('open')
  expect(await read({ state: 'accepted' })).toBe('accepted')
  expect(await read({ state: 'unknown' })).toBe('unknown')
  expect(await read({ state: 'none' })).toBe('unknown')
  expect(
    await read({ requestId: 'other', state: 'closed', mayRefresh: true })
  ).toBe('unknown')
  expect(await read()).toBe('unknown')
})
