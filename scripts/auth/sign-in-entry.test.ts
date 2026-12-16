// Every sign-in that starts a session goes through the page's one entry
// (hooks/auth/useSignIn.ts, lib/auth/accountMove.ts `enter`): no other file
// takes `signIn` from Convex Auth's `useAuthActions`.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const ENTRY = 'hooks/auth/useSignIn.ts'

/** Taking `signIn` from `useAuthActions`, destructured or by property. */
const TAKES_SIGN_IN =
  /(?:const|let|var)\s*\{[^}=]*\bsignIn\b[^}]*\}\s*=\s*useAuthActions\(\)|useAuthActions\(\)\s*\.\s*signIn\b|useAuthActions\(\)\s*\[\s*['"]signIn['"]\s*\]/

const sources = () =>
  execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      '*.ts',
      '*.tsx',
    ],
    {
      encoding: 'utf8',
    }
  )
    .split('\n')
    .filter(
      (file) =>
        file &&
        !file.startsWith('scripts/') &&
        !file.startsWith('e2e/') &&
        !file.startsWith('node_modules/')
    )

describe("Convex Auth's signIn", () => {
  it('is taken only by the one sign-in entry', () => {
    const takers = sources().filter((file) => {
      try {
        return TAKES_SIGN_IN.test(readFileSync(file, 'utf8'))
      } catch {
        return false
      }
    })
    expect(takers).toEqual([ENTRY])
  })

  it('the check finds each way of taking it', () => {
    for (const text of [
      'const { signIn } = useAuthActions()',
      'const { signOut, signIn: go } = useAuthActions()',
      'useAuthActions().signIn(provider)',
      "useAuthActions()['signIn']",
    ])
      expect(TAKES_SIGN_IN.test(text)).toBe(true)
    expect(TAKES_SIGN_IN.test('const { signOut } = useAuthActions()')).toBe(
      false
    )
  })
})
