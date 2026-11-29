import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * None of the first tip is in a page's first load, with the path switched
 * on as well as off: only its sheet's declaration (a title from props) and
 * the balance's hold point (shell/figureHold.ts, which the first tip's
 * store plugs into when it loads). The tip bar takes types only, and loads
 * the rest from the press.
 */
const staticImports = (path: string): string[] =>
  [...readFileSync(path, 'utf8').matchAll(/^import[^;]*?from '([^']+)'/gm)]
    .filter((m) => !/^import type /.test(m[0]))
    .map((m) => m[1] ?? '')

const FIRST_TIP =
  /(^|\/)(firstTip(Bar|State)?|FirstTipHandoff|newcomer\/title)$/

describe('the first tip in a first load', () => {
  for (const path of ['shell/figureHold.ts', 'shell/sheets/newcomer.ts'])
    it(`${path} imports nothing`, () => {
      expect(staticImports(path)).toEqual([])
    })

  for (const path of [
    'shell/liveBalance.ts',
    'shell/BalanceItem.tsx',
    'components/read/TipBar.tsx',
  ])
    it(`${path} imports none of the first tip`, () => {
      expect(
        staticImports(path).filter((from) => FIRST_TIP.test(from))
      ).toEqual([])
    })

  it('the balance reads the hold point', () => {
    expect(staticImports('shell/liveBalance.ts')).toContain('./figureHold')
  })
})
