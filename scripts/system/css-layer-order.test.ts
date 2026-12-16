import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  keepsOrder,
  layerOrder,
  ORDER_STATEMENT,
  startsWithOrder,
  usesAppLayers,
} from '../perf/css-layers'

const root = path.resolve(import.meta.dirname, '../..')
// The legacy pages' stylesheet (app/(legacy)/layout.tsx) uses Tailwind's
// own layers and never meets the application's.
const LEGACY = new Set(['app/globals.css'])

function cssFiles(dir: string): string[] {
  return readdirSync(path.join(root, dir)).flatMap((name) => {
    const rel = path.join(dir, name)
    if (statSync(path.join(root, rel)).isDirectory())
      return name === 'node_modules' ? [] : cssFiles(rel)
    return rel.endsWith('.css') ? [rel] : []
  })
}

describe('cascade layers in the source', () => {
  const files = ['system', 'shell', 'components', 'app']
    .flatMap(cssFiles)
    .filter((file) => !LEGACY.has(file))
  const layered = files.filter((file) =>
    usesAppLayers(readFileSync(path.join(root, file), 'utf8'))
  )

  it('finds the layered stylesheets, surfaces included', () => {
    expect(layered).toContain('system/system.css')
    expect(layered.some((file) => file.startsWith('components/'))).toBe(true)
  })

  it('every stylesheet that uses a layer begins with the order statement', () => {
    const missing = layered.filter(
      (file) => !startsWithOrder(readFileSync(path.join(root, file), 'utf8'))
    )
    expect(
      missing,
      `Begin each of these files with "${ORDER_STATEMENT}", before its first @layer rule`
    ).toEqual([])
  })
})

describe('the order a page meets', () => {
  it('reads statements and blocks across stylesheets in order', () => {
    expect(
      layerOrder([
        '@layer base{a{}}@layer components{b{}}@layer surfaces;',
        '@layer surfaces{c{}}',
      ])
    ).toEqual(['base', 'components', 'surfaces'])
  })

  it('a surface stylesheet met first breaks the order unless it states it', () => {
    const surface = '@layer surfaces{c{}}'
    const system = '@layer base{a{}}@layer components{b{}}'
    expect(keepsOrder(layerOrder([surface, system]))).toBe(false)
    const stated = '@layer base,components;@layer surfaces{c{}}'
    expect(keepsOrder(layerOrder([stated, system]))).toBe(true)
  })

  it('ignores layers that are not the application’s, and comments', () => {
    expect(
      layerOrder(['/* @layer surfaces; */@layer properties{}@layer base{}'])
    ).toEqual(['base'])
  })

  it('knows the order statement, however it is spaced', () => {
    expect(
      startsWithOrder('/* x */\n@layer base,  components, surfaces ;')
    ).toBe(true)
    expect(startsWithOrder('@layer surfaces {}')).toBe(false)
    expect(startsWithOrder('@layer base, surfaces, components;')).toBe(false)
  })
})
