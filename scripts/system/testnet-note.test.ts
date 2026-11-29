import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TESTNET_NOTE } from '@/system/components/TestnetNote'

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
  it('says one phrase', () => {
    expect(TESTNET_NOTE).toBe(
      'Quilltip runs on Stellar testnet. Tips are practice money.'
    )
  })

  it('leaves the old phrase nowhere in the new app', () => {
    const old = /Practice money only/i
    const found = NEW_SURFACES.flatMap((dir) => files(join(ROOT, dir)))
      .filter((path) => old.test(readFileSync(path, 'utf8')))
      .map((path) => relative(ROOT, path))
    expect(found).toEqual([])
  })
})
