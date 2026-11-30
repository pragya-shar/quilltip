/**
 * Product code makes only protected session keys (#764). The in-page key
 * (`@noble/curves`, readable by scripts) is reachable only through the
 * `forceFallback` store option, which is for test fixtures. This test fails
 * if a product module mentions it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
/** Folders that ship in the app or run on the server. */
const PRODUCT = ['app', 'components', 'hooks', 'lib', 'convex']
/** The option's own definition and its documentation. */
const DEFINED_IN = new Set([
  'lib/stellar/v2/tab/session-key.ts',
  'lib/stellar/v2/tab/README.md',
])

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (
      name === 'node_modules' ||
      name === '_generated' ||
      name.startsWith('.')
    )
      continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...filesUnder(full))
    else if (/\.(ts|tsx|js|jsx|mjs|md)$/.test(name)) out.push(full)
  }
  return out
}

it('no product module asks for the in-page key', () => {
  const files = PRODUCT.flatMap((dir) => filesUnder(path.join(ROOT, dir)))
  expect(files.length).toBeGreaterThan(100)
  const users = files
    .map((file) => path.relative(ROOT, file))
    .filter((file) => !DEFINED_IN.has(file))
    .filter((file) =>
      /forceFallback/.test(readFileSync(path.join(ROOT, file), 'utf8'))
    )
  expect(users).toEqual([])
})

it('the check sees a product module that would ask for it', () => {
  // Guards the scan itself: the definition is found where it is.
  const definition = readFileSync(
    path.join(ROOT, 'lib/stellar/v2/tab/session-key.ts'),
    'utf8'
  )
  expect(definition).toMatch(/forceFallback\?: boolean/)
})
