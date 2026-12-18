/** The setup calls of the local sign-in suite (e2e/auth/backendTime.ts):
 * made again for the backend's time limit alone, three tries in all. */
import { describe, expect, it } from 'vitest'
import { withinBackendTime } from '../../e2e/auth/backendTime'

const timedOut = () =>
  new Error(
    '[Request ID: 0000000000000000] Server Error\nUncaught Error: Function execution timed out (maximum duration: 1s)\n    at async createAccount'
  )

async function run(failures: Error[]) {
  const attempts: number[] = []
  const left = [...failures]
  const result = await withinBackendTime(async (attempt) => {
    attempts.push(attempt)
    const failure = left.shift()
    if (failure) throw failure
    return 'made'
  }).catch((error: unknown) => error)
  return { attempts, result }
}

describe('withinBackendTime', () => {
  it('makes a call that timed out again, and gives its answer', async () => {
    expect(await run([timedOut(), timedOut()])).toEqual({
      attempts: [1, 2, 3],
      result: 'made',
    })
  })
  it('gives up after three tries, with the last time-out', async () => {
    const third = timedOut()
    const { attempts, result } = await run([timedOut(), timedOut(), third])
    expect(attempts).toEqual([1, 2, 3])
    expect(result).toBe(third)
  })
  it('makes no second try for any other failure', async () => {
    for (const message of [
      'Server Error\nUncaught Error: Account already exists',
      'fetch failed',
      'Test timed out (maximum duration: 1s)',
      'InvalidSecret',
    ]) {
      const other = new Error(message)
      expect(await run([other])).toEqual({ attempts: [1], result: other })
    }
    // Nor for one that follows a time-out.
    const other = new Error('InvalidSecret')
    expect(await run([timedOut(), other])).toEqual({
      attempts: [1, 2],
      result: other,
    })
  })
})
