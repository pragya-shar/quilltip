/**
 * The default runtime's stand-ins for `node:crypto` (convex/lib/webCrypto.ts)
 * give what Node gives. The settings' fingerprint is stored and compared, so
 * one different digest would close the gift and the sponsor until their next
 * readiness check.
 */
import {
  createHash,
  randomBytes as nodeRandomBytes,
  randomInt,
} from 'node:crypto'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import { describe, expect, it } from 'vitest'
import { randomBytes, sha256Hex } from '../../convex/lib/webCrypto'

const nodeHash = (text: string) =>
  createHash('sha256').update(text).digest('hex')

describe('sha256Hex', () => {
  it.each([
    ['nothing', ''],
    ['the FIPS 180 example', 'abc'],
    [
      'settings as JSON',
      JSON.stringify({
        tab: 'C…',
        publicKey: 'G…',
        floor: '1000000000',
        gift: 50,
        rpc: 'https://rpc.example/?key=a&b="c"',
        key: 'invalid',
      }),
    ],
    ['text past ASCII', 'é ß 日本語 🖋️ \u0000 \u2028'],
    ['half a surrogate pair', 'a\ud83d b\udd8b'],
    ['the longest text that fits one block', 'x'.repeat(55)],
    ['a full block', 'x'.repeat(64)],
    ['many blocks', 'quill '.repeat(20_000)],
  ])('%s: as node:crypto', (_name, text) => {
    expect(sha256Hex(text)).toBe(nodeHash(text))
  })

  it('a known digest', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })

  it('2,000 random texts: as node:crypto', () => {
    for (let i = 0; i < 2_000; i++) {
      const text = Array.from({ length: randomInt(0, 200) }, () =>
        String.fromCharCode(randomInt(0, 0x10000))
      ).join('')
      expect(sha256Hex(text), JSON.stringify(text)).toBe(nodeHash(text))
    }
  })
})

describe('the credential id of the deploy the readiness check tries', () => {
  // `probeDeploy` writes 64 random bytes with `isoBase64URL.fromBuffer`.
  /** Node's own encoding, whichever Buffer the suite's `buffer` is. */
  const nodeBase64Url = (bytes: Uint8Array) => {
    const b = nodeRandomBytes(bytes.length)
    b.set(bytes)
    return b.toString('base64url')
  }
  const same = (bytes: Uint8Array<ArrayBuffer>) =>
    expect(isoBase64URL.fromBuffer(bytes)).toBe(nodeBase64Url(bytes))

  it.each([
    ['all zero', () => 0],
    ['all ones', () => 255],
    ['counting', (i: number) => i],
    ['every + and /', (i: number) => [0xfb, 0xff, 0xbf][i % 3]!],
  ])('%s: as Node writes base64url, at each length to 66', (_name, byte) => {
    for (let n = 0; n <= 66; n++)
      same(Uint8Array.from({ length: n }, (_, i) => byte(i)))
  })

  it('1,000 random ones: as Node writes base64url', () => {
    for (let i = 0; i < 1_000; i++) same(randomBytes(64))
  })
})

describe('randomBytes', () => {
  it('gives that many bytes, not the same ones twice', () => {
    for (const n of [0, 1, 32, 64]) expect(randomBytes(n)).toHaveLength(n)
    const seen = Array.from({ length: 100 }, () => randomBytes(32).join())
    expect(new Set(seen).size).toBe(100)
  })
})
