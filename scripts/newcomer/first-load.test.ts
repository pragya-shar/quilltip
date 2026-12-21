import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * None of the first tip is in a page's first load, with the path switched
 * on as well as off: its sheet's declaration and the account slot's hold
 * load with the first tip's store (shell/firstTip.ts). The tip bar takes
 * types only, and loads the rest from the press.
 */
const staticImports = (path: string): string[] =>
  [...readFileSync(path, 'utf8').matchAll(/^import[^;]*?from '([^']+)'/gm)]
    .filter((m) => !/^import type /.test(m[0]))
    .map((m) => m[1] ?? '')

const FIRST_TIP_PARTS =
  /(^|\/)(firstTip(Bar|State)?|FirstTipHandoff|newcomer\/title|figureHold|sheets\/newcomer)$/

describe('the first tip in a first load', () => {
  it('shell/figureHold.ts and shell/sheets/newcomer.ts import nothing at run time', () => {
    for (const path of ['shell/figureHold.ts', 'shell/sheets/newcomer.ts'])
      expect(staticImports(path), path).toEqual([])
  })

  for (const path of [
    'shell/liveBalance.ts',
    'shell/BalanceItem.tsx',
    'shell/sheets/index.ts',
    'shell/sheetStack.ts',
    'components/read/TipBar.tsx',
  ])
    it(`${path} imports none of the first tip`, () => {
      expect(
        staticImports(path).filter((from) => FIRST_TIP_PARTS.test(from))
      ).toEqual([])
    })

  it('the first tip declares its sheet and plugs the hold when it loads', () => {
    expect(staticImports('shell/firstTip.ts')).toEqual(
      expect.arrayContaining(['./figureHold', './sheets/newcomer'])
    )
  })
})

/** Every module and re-export a file loads at run time (no type-only
 * import, no `import()`), as repo paths; packages are left out. */
const runTimeDeps = (path: string): string[] => {
  const text = readFileSync(path, 'utf8')
  const froms = [...text.matchAll(/^(import|export)\s[^;]*?from\s+'([^']+)'/gm)]
    .filter((m) => !/^(import|export) type /.test(m[0]))
    .map((m) => m[2] ?? '')
  const bare = [...text.matchAll(/^import\s+'([^']+)'/gm)].map((m) => m[1]!)
  const resolved: string[] = []
  for (const from of [...froms, ...bare]) {
    const base = from.startsWith('@/')
      ? from.slice(2)
      : from.startsWith('.')
        ? normalize(join(dirname(path), from))
        : null
    if (base === null) continue
    const file = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
      .map((ext) => base + ext)
      .find((p) => existsSync(p) && !p.endsWith('/'))
    if (file && /\.(ts|tsx)$/.test(file)) resolved.push(file)
  }
  return resolved
}

/** Every repo module `entries` load at run time, by static imports. */
function firstLoadOf(entries: string[]): Set<string> {
  const seen = new Set<string>()
  const queue = [...entries]
  while (queue.length) {
    const path = queue.pop()!
    if (seen.has(path)) continue
    seen.add(path)
    queue.push(...runTimeDeps(path))
  }
  return seen
}

describe("the held first tip's code in a first load", () => {
  // What only the held tip loads: its own module and the signer it calls.
  const HELD_ONLY = [
    'components/newcomer/live/heldTip.ts',
    'lib/stellar/v2/tab/sign-tip.ts',
  ]

  it("the article page's first load reaches none of it", () => {
    const loaded = firstLoadOf([
      'components/read/ArticleIsland.tsx',
      'components/read/TipBar.tsx',
      'components/read/firstTipKit.tsx',
    ])
    // The walk does reach the page's own modules.
    expect(loaded.has('components/read/TipBar.tsx')).toBe(true)
    expect(HELD_ONLY.filter((p) => loaded.has(p))).toEqual([])
  })

  it('the live services load it only at a press, by import()', () => {
    const services = readFileSync(
      'components/newcomer/live/services.ts',
      'utf8'
    )
    expect(runTimeDeps('components/newcomer/live/services.ts')).not.toContain(
      'components/newcomer/live/heldTip.ts'
    )
    expect(services).toMatch(/import\('\.\/heldTip'\)/)
  })

  it('every other module takes its types only', () => {
    for (const path of [
      'components/newcomer/flow.ts',
      'components/newcomer/services.ts',
      'shell/firstTip.ts',
    ])
      expect(runTimeDeps(path), path).not.toContain(
        'components/newcomer/live/heldTip.ts'
      )
  })
})
