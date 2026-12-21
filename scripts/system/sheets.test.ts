import { describe, expect, it } from 'vitest'
import { SHEET_DECLARATIONS, SHEET_PACKAGES } from '@/shell/sheets'
import { registerSheet } from '@/shell/sheetRegistry'
import { sheetStack } from '@/shell/sheetStack'
import { vi } from 'vitest'
import { forgetSheet, preloadSheet } from '@/shell/sheets/loadSheet'

describe('declared sheets (shell/sheets)', () => {
  it('has one file per package', () => {
    expect(Object.keys(SHEET_PACKAGES).sort()).toEqual([
      'ops',
      'pocket',
      'read',
      'resources',
      'search',
      'shelf',
      'signin',
      'today',
      'write',
      'writer',
      'you',
    ])
  })

  it("uses each id once across packages, never the shell's own", () => {
    const ids = Object.values(SHEET_PACKAGES).flatMap((p) => Object.keys(p))
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain('pocket')
    expect(Object.keys(SHEET_DECLARATIONS).sort()).toEqual(ids.sort())
  })

  it('gives every sheet a title and a loader', () => {
    for (const [id, sheet] of Object.entries(SHEET_DECLARATIONS)) {
      expect(['string', 'function'], id).toContain(typeof sheet.title)
      expect(typeof sheet.load, id).toBe('function')
    }
  })
})

describe('sheets declared after the page (declareSheets)', () => {
  it('the first-tip sheet is declared with the first tip, not with the page', async () => {
    const { declaredSheet } = await import('@/shell/sheets')
    expect(SHEET_DECLARATIONS['first-tip']).toBeUndefined()
    await import('@/shell/firstTip')
    const sheet = declaredSheet('first-tip')
    expect(typeof sheet?.title).toBe('function')
    expect(typeof sheet?.load).toBe('function')
  })

  it('the earnings wallet sheet is declared by the surfaces that open it, not with the page', async () => {
    const { declaredSheet } = await import('@/shell/sheets')
    expect(SHEET_DECLARATIONS['pocket-wallet']).toBeUndefined()
    const { WALLET_SHEET } = await import('@/components/pocket/walletSheet')
    const sheet = declaredSheet(WALLET_SHEET)
    expect(sheet?.title).toBe('Your earnings wallet')
    expect(typeof sheet?.load).toBe('function')
  })

  it('refuses an id already declared', async () => {
    const { declareSheets } = await import('@/shell/declareLater')
    expect(() =>
      declareSheets({
        [Object.keys(SHEET_DECLARATIONS)[0]!]: {
          title: 'x',
          load: async () => ({ default: () => null }),
        },
      } as never)
    ).toThrow(/already declared/)
  })
})

describe('the sheet stack', () => {
  it('refuses an id nobody can draw, so no hidden entry stays open', () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(sheetStack.open('nothing-here')).toBe(false)
    expect(sheetStack.get().some((e) => e.id === 'nothing-here')).toBe(false)
    quiet.mockRestore()
  })

  it('opens a registered sheet once', () => {
    const Sheet = () => null
    registerSheet('test-registered', Sheet)
    expect(sheetStack.open('test-registered')).toBe(true)
    expect(sheetStack.open('test-registered')).toBe(true)
    expect(
      sheetStack.get().filter((e) => e.id === 'test-registered')
    ).toHaveLength(1)
  })

  it("refuses a second sheet under the same id, and the shell's own", () => {
    const Other = () => null
    expect(() => registerSheet('test-registered', Other)).toThrow(
      'already registered'
    )
    expect(() => registerSheet('pocket', Other)).toThrow()
  })
})

describe('sheet warm-up', () => {
  it('retries a rejected warm-up only when the caller asks', async () => {
    const id = 'read-share'
    const body = { default: () => null }
    const load = vi
      .spyOn(SHEET_DECLARATIONS[id]!, 'load')
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValue(body)
    try {
      const first = preloadSheet(id)
      await expect(first).rejects.toThrow('Unavailable')
      expect(preloadSheet(id)).toBe(first)
      await expect(preloadSheet(id, true)).rejects.toThrow('Unavailable')
      await expect(preloadSheet(id, true)).rejects.toThrow('Unavailable')
      await expect(preloadSheet(id, true)).resolves.toBe(body)
      expect(load).toHaveBeenCalledTimes(3)
    } finally {
      forgetSheet(id)
      load.mockRestore()
    }
  })
})
