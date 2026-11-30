import { readFileSync } from 'node:fs'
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
