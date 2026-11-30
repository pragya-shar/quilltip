/**
 * convex/_generated/api.d.ts lists every function module under convex/
 * (#946). Code generation needs a deployment, and every push runs it, so a
 * module missing from the committed file shows up only as a changed file
 * after a push. This check needs no deployment: it finds the modules with
 * the rule Convex's own bundler uses (`entryPoints` in
 * node_modules/convex/dist/esm/bundler/index.js, convex 1.48) and compares
 * them with the committed file, both ways.
 */
import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

const REPO = path.resolve(__dirname, '../..')
const CONVEX = path.join(REPO, 'convex')
const API = path.join(CONVEX, '_generated/api.d.ts')

/**
 * The convex version `convexModules` restates the rule of. Any other
 * installed version fails the pin below until the rule is read again: a
 * version catches every upgrade, also one that changes a helper of
 * `entryPoints` (its extension list, the folder walk) that a hash of the
 * function's own text would miss.
 */
export const RULE_READ_FROM_CONVEX = '1.48.0'

const EXTENSIONS = [
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.jsx',
]

/**
 * The modules code generation lists, as `lib/email`: Convex skips
 * `_generated`, dotfiles, `#` files, every `schema.ts`, names with more than
 * one dot, paths with a space, and TypeScript files with no import or
 * export. A folder holding `convex.config.ts` is a component and is skipped.
 */
export function convexModules(dir: string): string[] {
  const found: string[] = []
  const walk = (folder: string) => {
    if (folder !== dir && fs.existsSync(path.join(folder, 'convex.config.ts')))
      return
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name)
      const rel = path.relative(dir, full)
      if (entry.isDirectory()) {
        if (rel === '_generated') continue
        walk(full)
        continue
      }
      const base = entry.name
      if (!EXTENSIONS.some((ext) => rel.endsWith(ext))) continue
      if (base.startsWith('.') || base.startsWith('#')) continue
      if (base === 'schema.ts' || base === 'schema.js') continue
      if ((base.match(/\./g) ?? []).length > 1) continue
      if (rel.includes(' ')) continue
      if (
        (base.endsWith('.ts') || base.endsWith('.tsx')) &&
        !/^\s{0,100}(import|export)/m.test(fs.readFileSync(full, 'utf8'))
      )
        continue
      found.push(
        rel
          .replace(/\.[^.]+$/, '')
          .split(path.sep)
          .join('/')
      )
    }
  }
  walk(dir)
  return found.sort()
}

/** The modules a generated api.d.ts imports, and those it lists. */
export function listedModules(source: string) {
  const imported = [
    ...source.matchAll(/^import type \* as (\w+) from "\.\.\/(.+?)\.js";$/gm),
  ].map((m) => ({ name: m[1]!, module: m[2]! }))
  const listed = [
    ...source.matchAll(/^ {2}"?([\w/]+)"?: typeof (\w+);$/gm),
  ].map((m) => ({ module: m[1]!, name: m[2]! }))
  return { imported, listed }
}

describe('convex/_generated/api.d.ts lists every Convex module', () => {
  it('restates the module rule of the installed convex version', () => {
    const installed = (
      JSON.parse(
        fs.readFileSync(
          path.join(REPO, 'node_modules/convex/package.json'),
          'utf8'
        )
      ) as { version: string }
    ).version
    expect(
      installed,
      `convex is ${installed}, but the module rule in this file was read from ` +
        `${RULE_READ_FROM_CONVEX}. Read entryPoints() in ` +
        'node_modules/convex/dist/esm/bundler/index.js again, then update ' +
        'convexModules and RULE_READ_FROM_CONVEX together.'
    ).toBe(RULE_READ_FROM_CONVEX)
  })

  const modules = convexModules(CONVEX)
  const { imported, listed } = listedModules(fs.readFileSync(API, 'utf8'))

  it('finds the modules, and skips what code generation skips', () => {
    expect(modules.length).toBeGreaterThan(100)
    expect(modules).toContain('lib/unacceptedTabTips')
    for (const skipped of ['schema', 'lib/chain/schema', 'auth.config'])
      expect(modules).not.toContain(skipped)
  })

  it('imports each module once, and nothing else', () => {
    expect(imported.map((i) => i.module)).toEqual(modules)
  })

  it('lists each module under the name it imports, in the same order', () => {
    expect(listed).toEqual(
      imported.map((i) => ({ module: i.module, name: i.name }))
    )
    for (const { module, name } of imported)
      expect(name).toBe(module.replace(/\//g, '_'))
  })

  it('names a missing module', () => {
    const { imported: without } = listedModules(
      fs
        .readFileSync(API, 'utf8')
        .replace(/^import type \* as lib_email from .*\n/m, '')
    )
    const missing = modules.filter((m) => !without.some((i) => i.module === m))
    expect(missing).toEqual(['lib/email'])
  })
})
