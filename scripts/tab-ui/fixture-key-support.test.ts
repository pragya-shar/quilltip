/**
 * The fixtures' Ed25519 support check (e2e/fixtures/key-support.ts) and the
 * test-output lines it leads to (e2e/fixtures/keygen-console.ts), #658.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  SUPPORT_CHECK_ATTEMPTS,
  failureName,
  isEngineRejection,
  supportsEd25519WithRetry,
} from '../../e2e/fixtures/key-support'
import {
  keygenConsoleLine,
  keygenTestLabel,
} from '../../e2e/fixtures/keygen-console'
import { TabClientError } from '../../lib/stellar/v2/tab'

/** What the library throws when its check's generateKey rejects. */
function failedCheck(step = 'generateKey', name = 'OperationError') {
  const cause = new Error('check failed')
  cause.name = name
  return new TabClientError(
    'CRYPTO_UNAVAILABLE',
    'The WebCrypto Ed25519 check did not finish.',
    cause,
    [`check.${step}: ${name}`]
  )
}

function run(results: Array<boolean | Error>) {
  const notes: string[] = []
  const printed: string[] = []
  const check = vi.fn(async () => {
    const next = results.shift()
    if (next instanceof Error) throw next
    return next ?? true
  })
  const answer = supportsEd25519WithRetry({
    check,
    note: (s) => notes.push(s),
    print: (l) => printed.push(l),
    pauseMs: 0,
  })
  return { answer, check, notes, printed }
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

  it('tries the engine’s rejected check again and prints one countable line per retry', async () => {
    const { answer, check, notes, printed } = run([
      failedCheck(),
      failedCheck(),
      true,
    ])
    expect(await answer).toBe(true)
    expect(check).toHaveBeenCalledTimes(3)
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
    const { answer, check, printed } = run([
      failedCheck(),
      failedCheck(),
      failedCheck(),
    ])
    await expect(answer).rejects.toBeInstanceOf(TabClientError)
    expect(check).toHaveBeenCalledTimes(SUPPORT_CHECK_ATTEMPTS)
    expect(printed.at(-1)).toBe(
      'FIXTURE-KEYGEN-CHECK-FAILED errors=OperationError,OperationError,OperationError'
    )
  })

  it('does not retry any other failure: it fails at once with its own error', async () => {
    const plain = new TypeError('a bug')
    for (const error of [
      plain,
      failedCheck('generateKey', 'DataError'),
      failedCheck('sign', 'OperationError'),
      failedCheck('extractable', 'Error'),
      new TabClientError('PROTECTED_KEY_UNSUPPORTED', 'no protected key'),
    ]) {
      const { answer, check, printed } = run([error, true])
      await expect(answer).rejects.toBe(error)
      expect(check).toHaveBeenCalledTimes(1)
      expect(printed).toEqual([
        `FIXTURE-KEYGEN-CHECK-FAILED errors=${failureName(error)}`,
      ])
    }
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
    } finally {
      warn.mockRestore()
    }
  })

  it('names the engine rejection only for the library’s generateKey OperationError', () => {
    expect(isEngineRejection(failedCheck())).toBe(true)
    expect(isEngineRejection(failedCheck('sign'))).toBe(false)
    expect(isEngineRejection(failedCheck('generateKey', 'DataError'))).toBe(
      false
    )
    const bare = new Error('x')
    bare.name = 'OperationError'
    expect(isEngineRejection(bare)).toBe(false)
  })

  it('names the wrapped error, else the error, else the value', () => {
    expect(failureName(failedCheck())).toBe('OperationError')
    expect(failureName(new RangeError('x'))).toBe('RangeError')
    expect(failureName('nope')).toBe('nope')
  })
})

describe('the forwarded test-output line', () => {
  it('adds the engine after the tag', () => {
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

  it('names the project and the test when given, with no double quote inside', () => {
    const test = {
      project: 'webkit-focus',
      titlePath: ['e2e/tab-ui.spec.ts', 'a "short" tab', 'keeps its time'],
    }
    expect(
      keygenConsoleLine(
        'FIXTURE-KEYGEN-CHECK-RETRIED attempt=1 error=OperationError',
        'webkit',
        test
      )
    ).toBe(
      'FIXTURE-KEYGEN-CHECK-RETRIED engine=webkit project=webkit-focus ' +
        `test="e2e/tab-ui.spec.ts › a 'short' tab › keeps its time" ` +
        'attempt=1 error=OperationError'
    )
    expect(keygenTestLabel(test)).not.toMatch(/".*".*"/)
  })

  it('ignores every other console line', () => {
    expect(keygenConsoleLine('hello', 'webkit')).toBeNull()
    expect(keygenConsoleLine('note: FIXTURE-KEYGEN-X', 'webkit')).toBeNull()
  })
})
