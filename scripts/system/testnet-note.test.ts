import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  TESTNET_NOTE,
  TESTNET_NOTE_SHORT,
  TestnetNote,
} from '@/system/components/TestnetNote'

const ROOT = join(__dirname, '..', '..')
/** The new app: the system, the shell, its routes and its surfaces. */
const NEW_SURFACES = ['system', 'shell', 'app/(app)', 'components', 'e2e']
const SOURCE = /\.(tsx?|css|md)$/

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return SOURCE.test(name) ? [path] : []
  })
}

describe('the testnet note', () => {
  it('says one phrase in each form', () => {
    expect(TESTNET_NOTE).toBe(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
    expect(TESTNET_NOTE_SHORT).toBe('Stellar testnet. No cash value.')
  })

  it('draws the short form only when asked', () => {
    const long = renderToStaticMarkup(createElement(TestnetNote))
    const short = renderToStaticMarkup(
      createElement(TestnetNote, { short: true })
    )
    expect(long).toContain(TESTNET_NOTE)
    expect(long).not.toContain('data-form')
    expect(short).toContain(TESTNET_NOTE_SHORT)
    expect(short).toContain('data-form="short"')
  })

  it('no longer calls tips practice money', () => {
    const old = /Tips are practice money/i
    const found = NEW_SURFACES.flatMap((dir) => files(join(ROOT, dir)))
      .filter((path) => old.test(readFileSync(path, 'utf8')))
      .map((path) => relative(ROOT, path))
    expect(found).toEqual([])
  })

  it('leaves the old phrase nowhere in the new app', () => {
    const old = /Practice money only/i
    const found = NEW_SURFACES.flatMap((dir) => files(join(ROOT, dir)))
      .filter((path) => old.test(readFileSync(path, 'utf8')))
      .map((path) => relative(ROOT, path))
    expect(found).toEqual([])
  })
})
