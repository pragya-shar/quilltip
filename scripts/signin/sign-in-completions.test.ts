// Every place a sign-in completes in this browser, so a new one cannot
// appear without deciding how it marks the kept intent (lib/auth/intent).
// Only a completion that made the account may mark it created: the create
// form's own success (SignInForm: markIntentSignedIn(…, { created })) and
// Write's "Create a passkey and publish" (a passkey registration that
// succeeded); every other completion marks without it, or ends signed out,
// or is not this tab's.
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
  // A reset leaves no session behind: when signed out, its session is ended
  // before anything is stored; when signed in, it signs out again at once.
  'hooks/auth/usePasswordReset.ts': 'ends signed out',
  // A passkey sign-in: PasskeyChoice hands it to SignInForm, which marks
  // without created. A passkey registration from Write's Publish sheet:
  // Write marks it created (passkeyPublishHooks, below).
  'lib/passkey/ceremony.ts': 'marked by SignInForm or Write (passkey)',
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

  it('only a completion that made the account marks created', () => {
    const marking = files
      .map(rel)
      .filter((file) => /markIntentSignedIn\([^)]*created/.test(code(file)))
      .sort()
    expect(marking).toEqual([
      'components/signin/SignInForm.tsx',
      'lib/drafts/resumedPublish.ts',
    ])
    // Write marks once, in the passkey's `made` (its behaviour:
    // scripts/write/passkey-created-mark.test.ts), which follows only a
    // registration that succeeded.
    const write = code('lib/drafts/resumedPublish.ts')
    expect(write.match(/markIntentSignedIn\(/g)).toHaveLength(1)
    expect(code('components/write/editor/EditorApp.tsx')).not.toMatch(
      /markIntentSignedIn\(/
    )
    const publish = code('hooks/write/usePasskeyPublish.ts')
    expect(publish).toContain("usePasskeyAuth('register'")
    expect(publish.match(/hooks\.made\(/g)).toHaveLength(1)
    expect(publish).toMatch(
      /if \(result\.ok\) \{\s*setMade\(true\)\s*hooks\.made\(/
    )
    const form = code('components/signin/SignInForm.tsx')
    expect(form.match(/markIntentSignedIn\(/g)).toHaveLength(3)
    expect(form).toMatch(
      /markIntentSignedIn\(\s*result\.account,\s*undefined,\s*\{\s*created:\s*mode === 'create',?\s*\}\s*\)/
    )
  })

  it('a reset signs out after the sign-in that sets the password', () => {
    const reset = read('hooks/auth/usePasswordReset.ts')
    const verify = reset.indexOf("flow: 'reset-verification'")
    expect(verify).toBeGreaterThan(-1)
    expect(reset.indexOf('signOut()', verify)).toBeGreaterThan(verify)
  })

  it('a reset ends on the sign-in page by a full load', () => {
    const page = read('components/signin/ResetPassword.tsx')
    const done = page.slice(page.indexOf("if (step === 'done')"))
    // A plain link: an app link would move inside the app.
    const link = done.slice(done.indexOf('<a\n'), done.indexOf('</a>'))
    expect(link).toMatch(/href=\{signInHref\(/)
    expect(link).toMatch(/Sign in/)
  })
})
