/**
 * The public pages' function references (lib/convex/api.ts) name the same
 * functions as `convex/_generated/api`, which is `convex/server`'s `anyApi`,
 * and the pages do not take them from the generated api again. The build's
 * own guard (`perf:first-load`, scripts/perf/first-load.ts) refuses the
 * generated api and the `convex/server` entry in those pages' first load.
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import path from 'path'
import { anyApi, getFunctionName } from 'convex/server'
import { describe, expect, it } from 'vitest'
import { api } from '@/lib/convex/api'
import { forbiddenModules } from './first-load'

const ROOT = path.resolve(__dirname, '../..')
const SOURCE_DIRS = ['app', 'components', 'hooks', 'lib', 'shell', 'system']

/** The files on the public pages' first load that hold function references. */
const FIRST_LOAD_USERS = [
  'components/writer/useOwnPage.ts',
  'hooks/passages/usePassageActions.ts',
  'hooks/read/useArticleView.ts',
  'hooks/read/useKeptLines.ts',
  'shell/signOut/liveViewer.tsx',
]

function sources(dir: string): string[] {
  const full = path.join(ROOT, dir)
  return readdirSync(full).flatMap((name) => {
    const file = path.join(dir, name)
    if (statSync(path.join(ROOT, file)).isDirectory()) return sources(file)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [file] : []
  })
}

const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')
const LOCAL = /from '@\/lib\/convex\/api'/
/** A value import of the generated api (a type import brings no code). */
const GENERATED =
  /^import\s+(?!type\b)[^;]*?from\s+'@\/convex\/_generated\/api'/m

const users = SOURCE_DIRS.flatMap(sources).filter((file) =>
  LOCAL.test(read(file))
)
/** Every `api.<module>.<function>` path those files use. */
const used = [
  ...new Set(
    users.flatMap((file) =>
      [...read(file).matchAll(/\bapi((?:\.[A-Za-z_$][\w$]*)+)/g)].map(
        ([, keys = '']) => keys.slice(1)
      )
    )
  ),
].sort()

const at = (root: unknown, keys: string[]) =>
  keys.reduce((ref, key) => (ref as Record<string, unknown>)[key], root)
const nameOf = (root: unknown, keys: string[]) =>
  getFunctionName(at(root, keys) as Parameters<typeof getFunctionName>[0])
const thrown = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return 'nothing thrown'
}

describe('the local function references', () => {
  it('are what the first-load files use, and they no longer import the generated api', () => {
    for (const file of FIRST_LOAD_USERS) {
      expect(users, file).toContain(file)
      expect(GENERATED.test(read(file)), file).toBe(false)
    }
  })

  it('name every function those files use as the generated api does', () => {
    expect(used.length).toBeGreaterThanOrEqual(9)
    for (const keys of used.map((ref) => ref.split('.'))) {
      expect(nameOf(api, keys), keys.join('.')).toBe(nameOf(anyApi, keys))
    }
  })

  it('name a default export, a nested module, and refuse a module alone, as the generated api does', () => {
    for (const keys of [
      ['articles', 'default'],
      ['payments', 'tips', 'record'],
      ['a', 'b', 'c', 'default'],
    ])
      expect(nameOf(api, keys)).toBe(nameOf(anyApi, keys))
    expect(thrown(() => nameOf(api, ['articles']))).toBe(
      thrown(() => nameOf(anyApi, ['articles']))
    )
    const tag = (root: unknown) =>
      Object.prototype.toString.call(at(root, ['users', 'getCurrentUser']))
    expect(tag(api)).toBe(tag(anyApi))
    // What the client reads from a reference (convex/server's
    // getFunctionAddress): the name, else a component's reference path.
    for (const symbol of [
      Symbol.for('functionName'),
      Symbol.for('toReferencePath'),
    ])
      expect(
        Reflect.get(
          at(api, ['highlights', 'createHighlight']) as object,
          symbol
        )
      ).toBe(
        Reflect.get(
          at(anyApi, ['highlights', 'createHighlight']) as object,
          symbol
        )
      )
  })
})

describe("the public pages' first load", () => {
  it('refuses the generated api and the convex/server entry, and keeps the client its helpers', () => {
    const modules = [
      '[project]/convex/_generated/api.js',
      '[project]/node_modules/convex/dist/esm/server/index.js',
      '[project]/node_modules/.bun/convex@1.48.0/node_modules/convex/dist/esm/server/schema.js',
    ]
    for (const route of ['/[username]/[slug]', '/[username]'])
      expect(forbiddenModules(modules, route)).toHaveLength(3)
    expect(
      forbiddenModules(
        [
          '[project]/node_modules/convex/dist/esm/server/api.js',
          '[project]/node_modules/convex/dist/esm/server/functionName.js',
          '[project]/node_modules/convex/dist/esm/server/components/paths.js',
          '[project]/convex/_generated/dataModel.js',
        ],
        '/[username]/[slug]'
      )
    ).toEqual([])
  })
})
