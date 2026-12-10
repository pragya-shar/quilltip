/**
 * The measured pages' function references (lib/convex/api.ts) give the same
 * function address as `convex/_generated/api`, which is `convex/server`'s
 * `anyApi`, and the pages do not take them from the generated api again.
 * The build's own guard (`perf:first-load`, scripts/perf/first-load.ts)
 * refuses the generated api and the `convex/server` entry in every measured
 * first load.
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import path from 'path'
import { anyApi, getFunctionAddress } from 'convex/server'
import { describe, expect, it } from 'vitest'
import { api } from '@/lib/convex/api'
import {
  FIRST_LOAD_ROUTES,
  FORBIDDEN_FIRST_LOAD_MODULES,
  firstLoadModules,
  forbiddenModules,
} from './first-load'

const ROOT = path.resolve(__dirname, '../..')
const SOURCE_DIRS = ['app', 'components', 'hooks', 'lib', 'shell', 'system']

/** The files on the measured pages' first load that hold function
 * references. */
const FIRST_LOAD_USERS = [
  'components/search/find.ts',
  'components/signin/SignInForm.tsx',
  'components/today/rowsSource.ts',
  'components/writer/useOwnPage.ts',
  'hooks/profile/useProfile.ts',
  'hooks/shelf/useLiveShelf.ts',
  'hooks/write/deskQueries.ts',
  'hooks/write/useDrafts.ts',
  'hooks/write/useWriterAuth.ts',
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
/** What the Convex client reads from a reference: its address (a name, a
 * function handle or a component's reference path), through
 * `getFunctionName` and the calls behind it. */
const addressOf = (root: unknown, keys: string[]) =>
  getFunctionAddress(at(root, keys))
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

  it('give every function those files use the address the generated api gives', () => {
    expect(used.length).toBeGreaterThanOrEqual(12)
    for (const keys of used.map((ref) => ref.split('.'))) {
      expect(addressOf(api, keys), keys.join('.')).toEqual(
        addressOf(anyApi, keys)
      )
    }
  })

  it('address a default export and a nested module, refuse a module alone, and carry the same tag, as the generated api does', () => {
    for (const keys of [
      ['articles', 'default'],
      ['payments', 'tips', 'record'],
      ['a', 'b', 'c', 'default'],
    ])
      expect(addressOf(api, keys)).toEqual(addressOf(anyApi, keys))
    expect(thrown(() => addressOf(api, ['articles']))).toBe(
      thrown(() => addressOf(anyApi, ['articles']))
    )
    const tag = (root: unknown) =>
      Object.prototype.toString.call(at(root, ['users', 'getCurrentUser']))
    expect(tag(api)).toBe(tag(anyApi))
  })
})

/** An analyzer data file (`next experimental-analyze`): a 4-byte header
 * length, then the header, with each source path split under its parent
 * directories as the analyzer writes them. */
function analyzeData(paths: string[]): Uint8Array {
  const sources: { path: string; parent_source_index?: number }[] = [
    { path: '[project]/' },
  ]
  for (const full of paths) {
    let parent = 0
    const parts = full.replace('[project]/', '').split(/(?<=\/)/)
    for (const part of parts) {
      sources.push({ parent_source_index: parent, path: part })
      parent = sources.length - 1
    }
  }
  const header = {
    schema_version: 1,
    sources,
    output_files: [{ filename: '[client-fs]/_next/static/chunks/page.js' }],
    chunk_groups: [{ kind: 'render_dependent', output_file_indices: [0] }],
    chunk_parts: sources.map((_, index) => ({
      source_index: index,
      output_file_index: 0,
      compressed_size: 1,
    })),
  }
  const json = Buffer.from(JSON.stringify(header))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(json.byteLength)
  return Buffer.concat([length, json])
}

describe("the measured pages' first load", () => {
  it('refuses the generated api and the convex/server entry on every measured route, and keeps the client its helpers', () => {
    const modules = [
      '[project]/convex/_generated/api.js',
      '[project]/node_modules/convex/dist/esm/server/index.js',
      '[project]/node_modules/.bun/convex@1.48.0/node_modules/convex/dist/esm/server/schema.js',
    ]
    expect(FIRST_LOAD_ROUTES.length).toBeGreaterThanOrEqual(16)
    for (const route of FIRST_LOAD_ROUTES)
      expect(forbiddenModules(modules, route), route).toHaveLength(3)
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

  it('excepts no route, /write and its editor included', () => {
    const rule = FORBIDDEN_FIRST_LOAD_MODULES.find(({ label }) =>
      label.startsWith("convex/server's entry")
    )
    expect(rule?.allowedOn).toBeUndefined()
    expect(FIRST_LOAD_ROUTES).toEqual(
      expect.arrayContaining(['/write', '/write/[id]'])
    )
  })

  it('finds them through the analyzer data as the build writes it, with or without a module suffix', () => {
    for (const suffix of ['', ' [app-client] (ecmascript)']) {
      const { modules } = firstLoadModules(
        analyzeData([
          `[project]/convex/_generated/api.js${suffix}`,
          `[project]/node_modules/convex/dist/esm/server/schema.js${suffix}`,
          `[project]/node_modules/convex/dist/esm/server/api.js${suffix}`,
        ])
      )
      expect(
        forbiddenModules(modules, '/[username]/[slug]'),
        suffix || 'no suffix'
      ).toEqual([
        `convex/server's entry (convex/_generated/api: use lib/convex/api): [project]/convex/_generated/api.js${suffix}`,
        `convex/server's entry (convex/_generated/api: use lib/convex/api): [project]/node_modules/convex/dist/esm/server/schema.js${suffix}`,
      ])
    }
  })
})
