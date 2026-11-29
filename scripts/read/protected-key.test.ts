import { describe, expect, it, vi } from 'vitest'
import { keyHoldOf } from '@/components/read/protectedKey'
import { lineAddress } from '@/components/read/noKeyTip'

const noWait = () => Promise.resolve()

describe('keyHoldOf', () => {
  it('storage the money layer could not open is "no", with no engine check', async () => {
    const check = vi.fn(async () => true)
    expect(await keyHoldOf('storage-unavailable', check, noWait)).toBe('no')
    expect(check).not.toHaveBeenCalled()
  })

  it('an unread device state is "unknown"', async () => {
    const check = vi.fn(async () => false)
    expect(await keyHoldOf(null, check, noWait)).toBe('unknown')
    expect(await keyHoldOf(undefined, check, noWait)).toBe('unknown')
    expect(check).not.toHaveBeenCalled()
  })

  it('an engine that passes the check is "yes"', async () => {
    expect(await keyHoldOf('none', async () => true, noWait)).toBe('yes')
  })

  it('one failed check is not "cannot": a pass on the repeat is "yes"', async () => {
    const check = vi
      .fn<(c?: Crypto) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    const wait = vi.fn(noWait)
    expect(await keyHoldOf('none', check, wait)).toBe('yes')
    expect(check).toHaveBeenCalledTimes(2)
    expect(wait).toHaveBeenCalledTimes(1)
    // The repeat is a fresh check, not the page load's kept answer.
    expect(check.mock.calls[1]?.[0]).toBeDefined()
  })

  it('two failed checks are "no", and no more are made', async () => {
    const check = vi.fn(async () => false)
    expect(await keyHoldOf('gone', check, noWait)).toBe('no')
    expect(check).toHaveBeenCalledTimes(2)
  })
})

describe('lineAddress', () => {
  it('the article with the line anchor, on the given origin', () => {
    expect(lineAddress('https://quilltip.me', '/tomas/a-walk', 's-3-1')).toBe(
      'https://quilltip.me/tomas/a-walk#s-3-1'
    )
  })
  it('the article alone when no line is chosen', () => {
    expect(lineAddress('https://quilltip.me', '/tomas/a-walk', null)).toBe(
      'https://quilltip.me/tomas/a-walk'
    )
  })
  it('never another origin, whatever the path says', () => {
    for (const href of ['//evil.test/x', '/\\evil.test', 'https://evil.test'])
      expect(new URL(lineAddress('https://quilltip.me', href, null)).origin).toBe(
        'https://quilltip.me'
      )
  })
})
