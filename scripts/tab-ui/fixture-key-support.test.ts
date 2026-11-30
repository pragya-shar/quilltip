/**
 * The fixtures' Ed25519 support check (e2e/fixtures/key-support.ts) and the
 * test-output lines it leads to (e2e/fixtures/keygen-console.ts), #658.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  SUPPORT_CHECK_ATTEMPTS,
  failureName,
  supportsEd25519WithRetry,
} from '../../e2e/fixtures/key-support'
import { keygenConsoleLine } from '../../e2e/fixtures/keygen-console'
import { TabClientError } from '../../lib/stellar/v2/tab'

/** What the library throws since #777 when its check's generateKey rejects. */
const rejectedCheck = () => {
  const cause = new Error('generateKey failed')
  cause.name = 'OperationError'
  return new TabClientError(
    'CRYPTO_UNAVAILABLE',
    'The WebCrypto Ed25519 check did not finish.',
    cause,
    ['check.generateKey: OperationError']
  )
}

function run(results: Array<boolean | Error>) {
  const notes: string[] = []
  const printed: string[] = []
  const repeats: string[] = []
  const check = vi.fn(async () => {
    const next = results.shift()
    if (next instanceof Error) throw next
    return next ?? true
  })
  const answer = supportsEd25519WithRetry({
    check,
    note: (s) => notes.push(s),
    print: (l) => printed.push(l),
    onRetry: (attempt, name) => repeats.push(`${attempt} ${name}`),
    pauseMs: 0,
  })
  return { answer, check, notes, printed, repeats }
}

describe('the fixtures’ Ed25519 support check', () => {
  it('answers at once, with no line, when the check settles', async () => {
    for (const supported of [true, false]) {
      const { answer, check, notes, printed } = run([supported])
      expect(await answer).toBe(supported)
      expect(check).toHaveBeenCalledTimes(1)
      expect(notes).toEqual([])
      expect(printed).toEqual([])
    }
  })

  it('tries a rejected check again and prints one countable line per retried failure', async () => {
    const { answer, check, notes, printed, repeats } = run([
      rejectedCheck(),
      rejectedCheck(),
      true,
    ])
    expect(await answer).toBe(true)
    expect(check).toHaveBeenCalledTimes(3)
    // Each repeat is reported apart, so a caller can count the checks it
    // asked for (#905).
    expect(repeats).toEqual(['1 OperationError', '2 OperationError'])
    expect(printed).toEqual([
      'FIXTURE-KEYGEN-CHECK-RETRIED attempt=1 error=OperationError',
      'FIXTURE-KEYGEN-CHECK-RETRIED attempt=2 error=OperationError',
    ])
    expect(notes).toEqual([
      'key support check attempt 1 failed (OperationError), retried',
      'key support check attempt 2 failed (OperationError), retried',
    ])
  })

  it('gives up after the last attempt with a line naming every failure', async () => {
    const plain = new Error('x')
    plain.name = 'TypeError'
    const { answer, check, notes, printed } = run([
      rejectedCheck(),
      plain,
      rejectedCheck(),
    ])
    await expect(answer).rejects.toThrow(
      `failed ${SUPPORT_CHECK_ATTEMPTS} times (OperationError, TypeError, OperationError)`
    )
    expect(check).toHaveBeenCalledTimes(SUPPORT_CHECK_ATTEMPTS)
    expect(printed).toEqual([
      'FIXTURE-KEYGEN-CHECK-RETRIED attempt=1 error=OperationError',
      'FIXTURE-KEYGEN-CHECK-RETRIED attempt=2 error=TypeError',
      'FIXTURE-KEYGEN-CHECK-FAILED errors=OperationError,TypeError,OperationError',
    ])
    expect(notes.at(-1)).toBe(
      'key support check failed 3 times (OperationError, TypeError, OperationError)'
    )
  })

  it('does not retry a check that never settles: a stall is the scenario’s, not a rejection', async () => {
    const check = vi.fn(() => new Promise<boolean>(() => {}))
    const answer = supportsEd25519WithRetry({ check, pauseMs: 0 })
    const settled = await Promise.race([
      answer.then(() => true),
      new Promise((r) => setTimeout(r, 50, false)),
    ])
    expect(settled).toBe(false)
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('runs the library check by default and prints to the page console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Node has WebCrypto Ed25519; nothing to print.
      expect(await supportsEd25519WithRetry({ pauseMs: 0 })).toBe(true)
      expect(warn).not.toHaveBeenCalled()
      await supportsEd25519WithRetry({
        check: (() => {
          let n = 0
          return async () => {
            if (n++ === 0) throw rejectedCheck()
            return true
          }
        })(),
        pauseMs: 0,
      })
      expect(warn).toHaveBeenCalledWith(
        'FIXTURE-KEYGEN-CHECK-RETRIED attempt=1 error=OperationError'
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('names the wrapped error, else the error, else the value', () => {
    expect(failureName(rejectedCheck())).toBe('OperationError')
    expect(failureName(new RangeError('x'))).toBe('RangeError')
    expect(failureName('nope')).toBe('nope')
  })
})

describe('the forwarded test-output line', () => {
  it('adds the engine after the tag, as the ready-key lines do', () => {
    expect(
      keygenConsoleLine(
        'FIXTURE-KEYGEN-CHECK-RETRIED attempt=1 error=OperationError',
        'webkit'
      )
    ).toBe(
      'FIXTURE-KEYGEN-CHECK-RETRIED engine=webkit attempt=1 error=OperationError'
    )
    expect(
      keygenConsoleLine('FIXTURE-KEYGEN-CHECK-FAILED errors=A,B,C', 'webkit')
    ).toBe('FIXTURE-KEYGEN-CHECK-FAILED engine=webkit errors=A,B,C')
  })

  it('ignores every other console line', () => {
    expect(keygenConsoleLine('hello', 'webkit')).toBeNull()
    expect(keygenConsoleLine('note: FIXTURE-KEYGEN-X', 'webkit')).toBeNull()
  })
})
