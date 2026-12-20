import { Scrypt } from 'lucia'
import { expect, vi } from 'vitest'

// convex-test prohibits timers inside mutations. Waiting here both exceeds
// the production mutation budget and fails immediately if work moves back.
export async function withSlowPassword<T>(
  method: 'hash' | 'verify',
  run: () => Promise<T>
): Promise<T> {
  const delay = () => new Promise<void>((done) => setTimeout(done, 1050))
  const { hash, verify } = Scrypt.prototype
  const spy =
    method === 'hash'
      ? vi.spyOn(Scrypt.prototype, 'hash').mockImplementation(async function (
          this: Scrypt,
          value
        ) {
          await delay()
          return hash.call(this, value)
        })
      : vi.spyOn(Scrypt.prototype, 'verify').mockImplementation(async function (
          this: Scrypt,
          stored,
          value
        ) {
          await delay()
          return verify.call(this, stored, value)
        })
  try {
    const result = await run()
    expect(spy).toHaveBeenCalledTimes(1)
    return result
  } finally {
    spy.mockRestore()
  }
}
