/**
 * Whether this browser can hold a device key that script cannot read (a
 * non-extractable WebCrypto Ed25519 key). The services' `prepare()` asks it
 * each time the sheet opens; nothing is cached, so one bad moment never
 * becomes a lasting answer.
 *
 * 'no' only for an engine that is unsupported: no WebCrypto at all, or
 * Ed25519 refused as not supported on every try. Anything else (a failure
 * that may pass, a key that came back readable once) is 'yes': the passkey
 * path goes on, and a key that really cannot be made there ends in the
 * sheet's own refusal, with no retry.
 *
 * Also 'no' without Web Locks: a key that cannot be reserved for one tab is
 * never made or offered (lib/addMoney/deviceKey.ts), and this answer comes
 * before the passkey, never after it.
 */
import { crossTabLocksSupported } from '@/lib/browser/crossTabLock'

export const KEY_SUPPORT_TRIES = 3

type Subtle = Pick<SubtleCrypto, 'generateKey'>

export async function keySupport(
  /** This browser's WebCrypto, or null where there is none. */
  subtle: Subtle | null | undefined = globalThis.crypto?.subtle,
  tries: number = KEY_SUPPORT_TRIES,
  /** Whether this browser can hold a lock across tabs. */
  locks: () => boolean = crossTabLocksSupported
): Promise<'yes' | 'no'> {
  if (!locks()) return 'no'
  if (!subtle || typeof subtle.generateKey !== 'function') return 'no'
  let notSupported = 0
  for (let i = 0; i < tries; i++) {
    try {
      const pair = (await subtle.generateKey({ name: 'Ed25519' }, false, [
        'sign',
        'verify',
      ])) as CryptoKeyPair
      if (pair?.privateKey && pair.privateKey.extractable === false)
        return 'yes'
    } catch (error) {
      if ((error as { name?: unknown } | null)?.name === 'NotSupportedError')
        notSupported += 1
    }
  }
  return notSupported === tries ? 'no' : 'yes'
}
