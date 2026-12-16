import { describe, expect, it, vi } from 'vitest'
import { KEY_SUPPORT_TRIES, keySupport } from '@/components/newcomer/keySupport'

const pair = (extractable = false) =>
  ({
    privateKey: { extractable } as CryptoKey,
    publicKey: { extractable: true } as CryptoKey,
  }) as CryptoKeyPair
const withLocks = () => true
const named = (name: string) => Object.assign(new Error(name), { name })

/** A generateKey that answers in turn from the list. */
const engine = (...answers: (CryptoKeyPair | Error)[]) => {
  const generateKey = vi.fn(async () => {
    const next = answers.shift() ?? pair()
    if (next instanceof Error) throw next
    return next
  })
  return { generateKey } as unknown as Pick<SubtleCrypto, 'generateKey'> & {
    generateKey: ReturnType<typeof vi.fn>
  }
}

describe('whether this browser can keep a key script cannot read', () => {
  it('a single thrown check is not "unsupported": the passkey path goes on', async () => {
    for (const error of [
      named('DataCloneError'),
      named('OperationError'),
      named('NotSupportedError'),
    ]) {
      const subtle = engine(error, pair())
      expect(await keySupport(subtle, KEY_SUPPORT_TRIES, withLocks)).toBe('yes')
      expect(subtle.generateKey).toHaveBeenCalledTimes(2)
    }
  })

  it('failures that are not "not supported" never route to a wallet', async () => {
    const subtle = engine(
      named('OperationError'),
      named('DataCloneError'),
      named('OperationError')
    )
    expect(await keySupport(subtle, KEY_SUPPORT_TRIES, withLocks)).toBe('yes')
    expect(subtle.generateKey).toHaveBeenCalledTimes(KEY_SUPPORT_TRIES)
  })

  it('an engine that refuses Ed25519 on every try is unsupported', async () => {
    const subtle = engine(
      named('NotSupportedError'),
      named('NotSupportedError'),
      named('NotSupportedError')
    )
    expect(await keySupport(subtle, KEY_SUPPORT_TRIES, withLocks)).toBe('no')
  })

  it('no WebCrypto at all is unsupported', async () => {
    expect(await keySupport(null, KEY_SUPPORT_TRIES, withLocks)).toBe('no')
  })

  it('remembers nothing: a later check asks the engine again', async () => {
    const subtle = engine(
      named('NotSupportedError'),
      named('NotSupportedError'),
      named('NotSupportedError'),
      pair()
    )
    expect(await keySupport(subtle, KEY_SUPPORT_TRIES, withLocks)).toBe('no')
    expect(await keySupport(subtle, KEY_SUPPORT_TRIES, withLocks)).toBe('yes')
  })

  it('a key that comes back readable is tried again, and is not "unsupported"', async () => {
    const subtle = engine(pair(true), pair(false))
    expect(await keySupport(subtle, KEY_SUPPORT_TRIES, withLocks)).toBe('yes')
    expect(subtle.generateKey).toHaveBeenCalledTimes(2)
  })
})

describe('a browser without Web Locks', () => {
  it('says no before any key is made, so no passkey is asked for', async () => {
    const subtle = engine(pair())
    expect(await keySupport(subtle, KEY_SUPPORT_TRIES, () => false)).toBe('no')
    expect(subtle.generateKey).not.toHaveBeenCalled()
  })
})
