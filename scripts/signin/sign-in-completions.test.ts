// Every place a sign-in completes in this browser, so a new one cannot
// appear without deciding how it marks the kept intent (lib/auth/intent).
// Only the create form's own success may mark it created
// (SignInForm: markIntentSignedIn(…, { created })); every other completion
// marks without it, or ends signed out, or is not this tab's.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../..')
const DIRS = ['app', 'components', 'hooks', 'lib', 'shell']

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...sources(full))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name))
      out.push(full)
  }
  return out
}
const files = DIRS.flatMap((dir) => sources(path.join(root, dir)))
const rel = (file: string) => path.relative(root, file)
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
/** The code without its comments: a comment naming a call is not one. */
const code = (file: string) =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

/**
 * Where Convex Auth's `signIn` is called to sign someone in, and why each
 * is safe for the created mark.
 */
const COMPLETIONS: Record<string, string> = {
  // Sign in and create: SignInForm marks after each (created only on a
  // create's own success).
  'hooks/auth/usePasswordAuth.ts': 'marked by SignInForm',
  // A reset signs in to set the password, then signs out at once; the
  // person signs in again through the form.
  'hooks/auth/usePasswordReset.ts': 'ends signed out',
  // A passkey sign-in: PasskeyChoice hands it to SignInForm, which marks
  // without created.
  'lib/passkey/ceremony.ts': 'marked by SignInForm (passkey)',
}

describe('sign-in completions', () => {
  it('are only the listed ones', () => {
    const calling = files
      .map(rel)
      .filter((file) => {
        const text = code(file)
        return (
          /\bsignIn\(\s*['"](password|passkey)['"]/.test(text) ||
          /\.signIn\(\s*['"](password|passkey)['"]/.test(text)
        )
      })
      .sort()
    expect(calling).toEqual(Object.keys(COMPLETIONS).sort())
  })

  it('only the create form marks created, and only for a create', () => {
    const marking = files
      .map(rel)
      .filter((file) => /markIntentSignedIn\([^)]*created/.test(code(file)))
    expect(marking).toEqual(['components/signin/SignInForm.tsx'])
    const form = code('components/signin/SignInForm.tsx')
    expect(form.match(/markIntentSignedIn\(/g)).toHaveLength(3)
    expect(form).toContain(
      "markIntentSignedIn(undefined, { created: mode === 'create' })"
    )
  })

  it('a reset signs out after the sign-in that sets the password', () => {
    const reset = read('hooks/auth/usePasswordReset.ts')
    const verify = reset.indexOf("flow: 'reset-verification'")
    expect(verify).toBeGreaterThan(-1)
    expect(reset.indexOf('await signOut()', verify)).toBeGreaterThan(verify)
  })
})
