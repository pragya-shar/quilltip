// @vitest-environment happy-dom
/**
 * Which messages the page answers itself (lib/payments/sentOnce.ts): only a
 * prepare or a voucher of an earlier page load. What the client then does
 * with the answer is proven with the real client in
 * scripts/auth/heard-socket.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Once = typeof import('@/lib/payments/sentOnce')
type Load = typeof import('@/lib/payments/pageLoad')
let once: Once
let load: Load['pageLoad']

beforeEach(async () => {
  vi.resetModules()
  once = await import('@/lib/payments/sentOnce')
  load = (await import('@/lib/payments/pageLoad')).pageLoad
})
afterEach(() => {
  // The page is on the screen again for the next case.
  back()
})

/** The page is put away and comes back from the browser's memory. */
function away() {
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
}
function back() {
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
}

/** One call under way, and the message Convex's client sends for it. */
function call(path: string, args: Record<string, unknown>, number = 7) {
  return JSON.stringify({
    type: 'Mutation',
    requestId: number,
    udfPath: path,
    args: [args],
  })
}
function open(
  path: 'tabs:prepareTip' | 'tabs:submitTip',
  id: string,
  press?: string
) {
  let end!: (value: string) => void
  let fail!: (error: Error) => void
  const result = once.sentOnce(
    path,
    id,
    press,
    () =>
      new Promise<string>((resolve, reject) => {
        end = resolve
        fail = reject
      })
  )
  return { result, end, fail }
}

describe('a call made on this page load', () => {
  it('leaves, the first time and at a new connection', () => {
    open('tabs:prepareTip', 'r1')
    open('tabs:submitTip', 'p1')
    for (let time = 0; time < 2; time += 1) {
      expect(
        once.answerOnDevice(call('tabs:prepareTip', { requestId: 'r1' }))
      ).toBeNull()
      expect(
        once.answerOnDevice(call('tabs:submitTip', { prepareId: 'p1' }))
      ).toBeNull()
    }
  })
})

describe('a call made before the page was put away', () => {
  it.each([
    ['tabs:prepareTip', { requestId: 'r1', tabId: 'x' }, 'r1'],
    ['tabs:submitTip', { prepareId: 'p1', signature: 'x' }, 'p1'],
  ] as const)('%s is refused on the device', (path, args, id) => {
    open(path, id)
    away()
    back()
    expect(JSON.parse(once.answerOnDevice(call(path, args, 31))!)).toEqual({
      type: 'MutationResponse',
      requestId: 31,
      success: false,
      result: once.NOT_THIS_LOAD.message,
      errorData: once.NOT_THIS_LOAD,
      logLines: [],
    })
  })

  it('is refused while the page is still away', () => {
    open('tabs:submitTip', 'p1')
    away()
    expect(
      once.answerOnDevice(call('tabs:submitTip', { prepareId: 'p1' }))
    ).not.toBeNull()
  })

  it('leaves when the same tip is pressed again on this load', () => {
    open('tabs:prepareTip', 'r1')
    away()
    back()
    open('tabs:prepareTip', 'r1')
    expect(
      once.answerOnDevice(call('tabs:prepareTip', { requestId: 'r1' }))
    ).toBeNull()
  })

  it.each([
    ['tabs:prepareTip', 'requestId'],
    ['tabs:submitTip', 'prepareId'],
  ] as const)(
    '%s of an earlier press is refused, also while the next press of the same tip asks on this load',
    (path, by) => {
      open(path, 'r1', 'one')
      away()
      back()
      open(path, 'r1', 'two')
      const said = (pressId?: string) =>
        once.answerOnDevice(call(path, { [by]: 'r1', pressId }))
      expect(said('one')).not.toBeNull()
      expect(said('two')).toBeNull()
      // A call that nobody here made leaves as it is.
      expect(said()).toBeNull()
    }
  )

  it.each([['answered'], ['refused']])(
    'is forgotten once it is %s',
    async (how) => {
      const made = open('tabs:prepareTip', 'r1')
      const other = open('tabs:prepareTip', 'r2')
      if (how === 'answered') {
        made.end('ok')
        await expect(made.result).resolves.toBe('ok')
      } else {
        made.fail(new Error('no'))
        await expect(made.result).rejects.toThrow('no')
      }
      away()
      back()
      // Nothing of it is open, so a message with its id is not of it.
      expect(
        once.answerOnDevice(call('tabs:prepareTip', { requestId: 'r1' }))
      ).toBeNull()
      expect(
        once.answerOnDevice(call('tabs:prepareTip', { requestId: 'r2' }))
      ).not.toBeNull()
      other.end('ok')
    }
  )

  it.each([
    ['another request', call('tabs:prepareTip', { requestId: 'r2' })],
    [
      'the id in the other call',
      call('tabs:submitTip', { requestId: 'r1', prepareId: 'r1' }),
    ],
    ['a tip without its id', call('tabs:prepareTip', {})],
    ['another function', call('write:saveDraft', { requestId: 'r1' })],
    ['closing the tip', call('tabs:releasePrepare', { requestId: 'r1' })],
    ['a name every object has', call('toString', { requestId: 'r1' })],
    [
      'a question',
      JSON.stringify({
        type: 'ModifyQuerySet',
        modifications: [{ udfPath: 'tabs:prepareTip', args: [{}] }],
      }),
    ],
    [
      'an action of the same name',
      call('tabs:prepareTip', { requestId: 'r1' }).replace(
        '"Mutation"',
        '"Action"'
      ),
    ],
    [
      'a mutation with no arguments',
      '{"type":"Mutation","udfPath":"tabs:prepareTip"}',
    ],
    ['words that are no JSON', 'ping'],
    ['a text with nothing in it', ''],
    ['the word null', 'null'],
  ])('%s leaves as it is', (_name, message) => {
    open('tabs:prepareTip', 'r1')
    away()
    back()
    expect(once.answerOnDevice(message)).toBeNull()
  })
})

it('is the one rule the socket asks', async () => {
  const { onDevice } = await import('@/lib/convex/onDevice')
  expect(onDevice.answer).toBe(once.answerOnDevice)
  expect(load.mark()).toEqual(expect.any(String))
})
