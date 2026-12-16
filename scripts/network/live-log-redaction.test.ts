import { expect, test } from 'vitest'
import { logSafeArgs, type ArgCheck } from '../lib/live-args'
import { parseLiveReadRequest } from '../lib/live-read'

const MARKER = 'PRIVATEFIXTUREMARKER'

test('shows the form of a read argument while forwarding the checked input', () => {
  const args = JSON.stringify({
    paginationOpts: { numItems: 5, cursor: MARKER },
  })
  const result = parseLiveReadRequest(['auth:planEmailKeys', args])
  expect('request' in result && result.request.detail).toBe(
    'read auth:planEmailKeys {"paginationOpts":"<page>"}'
  )
  expect('request' in result && result.request.convexArgs).toEqual([
    'run',
    'auth:planEmailKeys',
    args,
  ])
  const refused = parseLiveReadRequest([
    'chain/config:getChainConfig',
    JSON.stringify({ [MARKER]: true }),
  ])
  expect('refusals' in refused && refused.refusals[0]?.message).toContain(
    '<name>'
  )
  expect(JSON.stringify(refused)).not.toContain(MARKER)
})

test('a malformed log form hides the argument value', () => {
  const malformed = Object.assign(() => null, {
    logForm: 'unrecognized',
  }) as unknown as ArgCheck
  expect(logSafeArgs({ sample: malformed }, { sample: MARKER })).toBe(
    '{"sample":"<hidden>"}'
  )
})
