import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { FAILURE_COPY } from '@/lib/copy/payment-states'
import { TAB_FUND_FORM } from '@/lib/copy/tab'

/**
 * How long Quilltip takes to show what Stellar testnet confirmed is not
 * known, so no sentence about money or quick tips names a time for it. The
 * sentences below name one for another reason, and are the only ones.
 */
const FOLDERS = ['components/pocket', 'lib/pocket', 'lib/addMoney']

const NAMES_A_TIME =
  /\b(?:a|one|few|several|\d+)\s+(?:seconds?|moments?|minutes?|hours?)\b|\bshortly\b|\bmomentarily\b/i

const ALLOWED: Record<string, string[]> = {
  'when a press may be tried again': [
    'Your money is safe and nothing you sent is lost. Reading works as usual; try again in a moment.',
    'Quilltip is catching up with Stellar testnet. Try again in a minute.',
    'Quilltip does not list this approval yet. Try again in a minute.',
    'Dollar amounts are not available right now. Try again in a few minutes.',
    'Your balance has not unlocked on Stellar testnet yet. Try again in a few minutes.',
  ],
  'a limit Quilltip sets itself': [
    'Not sent yet. Send it now, or leave it and it is cancelled within a few minutes.',
    'The approval came back too late. Try again and approve within a few minutes.',
  ],
  'how far an estimate can move': [
    'The time follows Stellar testnet and can move by a few minutes.',
  ],
  'how long a tip usually takes, not the balance': [
    'A tip shows here the moment a reader sends it, and usually arrives within a minute on Stellar testnet.',
  ],
}

const filesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return filesIn(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })

/** Every piece of text a file can show, without its comments. */
function textsOf(name: string, source: string): string[] {
  const texts: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isJsxText(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      texts.push(node.text.replace(/\s+/g, ' ').trim())
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true))
  return texts
}

const timesIn = (name: string, source: string) =>
  textsOf(name, source).filter((text) => NAMES_A_TIME.test(text))

describe('no sentence names a time that Quilltip cannot keep', () => {
  it('names a time only where one is known', () => {
    const found = FOLDERS.flatMap(filesIn).flatMap((path) =>
      timesIn(path, readFileSync(path, 'utf8'))
    )
    expect([...new Set(found)].sort()).toEqual(
      Object.values(ALLOWED).flat().sort()
    )
  })

  it('says so of the tab pages’ two sentences too', () => {
    expect(TAB_FUND_FORM.waitUnknown).not.toMatch(NAMES_A_TIME)
    expect(FAILURE_COPY.quickTipsConfirming.detail).not.toMatch(NAMES_A_TIME)
  })

  it('says what Stellar testnet confirmed before it says a figure is updating', () => {
    const updating = FOLDERS.flatMap(filesIn)
      .flatMap((path) => textsOf(path, readFileSync(path, 'utf8')))
      .filter((text) => /\b(?:balance is|earnings are) updating\b/.test(text))
    expect(updating).toHaveLength(5)
    for (const text of updating)
      expect(text).toMatch(/Stellar testnet.*\bupdating\b/)
  })

  it('finds a time in a string, a template and an element’s text', () => {
    expect(
      timesIn(
        'sample.tsx',
        [
          "const a = 'Your balance shows it in a few minutes.'",
          'const b = `${c} added. Your balance shows it in a moment.`',
          'const d = <p>Your balance shows it in 5 minutes.</p>',
          '// It follows a minute or more later.',
        ].join('\n')
      )
    ).toEqual([
      'Your balance shows it in a few minutes.',
      'added. Your balance shows it in a moment.',
      'Your balance shows it in 5 minutes.',
    ])
  })
})
