import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Every page's first load may hold the first tip's state and switch
 * (shell/firstTipState.ts), never its rules (shell/firstTip.ts) or what the
 * bar calls (shell/firstTipBar.ts), the title rule or the bar's hand-off
 * (components/read/FirstTipHandoff.tsx): those load when a first tip starts.
 * This holds with the path switched on, not only in a build with it off.
 */
const staticImports = (path: string): string[] =>
  [...readFileSync(path, 'utf8').matchAll(/^import[^;]*?from '([^']+)'/gm)]
    .filter((m) => !/^import type /.test(m[0]))
    .map((m) => m[1] ?? '')

const RULES = /(^|\/)(firstTip(Bar)?|FirstTipHandoff|newcomer\/title)$/

describe('the first tip in a first load', () => {
  it('the state module imports only React and types', () => {
    expect(staticImports('shell/firstTipState.ts')).toEqual(['react'])
  })

  it('the sheet declaration imports only types: its title comes in props', () => {
    expect(staticImports('shell/sheets/newcomer.ts')).toEqual([])
  })

  for (const path of ['shell/liveBalance.ts', 'components/read/TipBar.tsx'])
    it(`${path} imports the state module, not the first tip's rules`, () => {
      const imports = staticImports(path)
      expect(imports.filter((from) => RULES.test(from))).toEqual([])
      expect(imports.some((from) => /firstTipState$/.test(from))).toBe(true)
    })
})
