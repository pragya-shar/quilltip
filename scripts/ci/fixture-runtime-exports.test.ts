import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build, type Plugin } from 'esbuild'
import { describe, expect, it } from 'vitest'

/**
 * Each fixture build that stands in for `convex/react` bundles product code
 * against one runtime file. When product code imports a name that runtime
 * lacks (#740: `useQueries`), the fixture server fails to build and its CI
 * shard fails before a test runs. This test bundles each such build's entry
 * with esbuild over the same stand-ins and fails on the missing export.
 *
 * The stand-in patterns are read from each server file, not copied: the
 * `convex/react` pattern maps to the runtime; any other `@/` pattern there is
 * a stand-in too and is not followed. Packages are not followed. A
 * `bun run test:e2e:fixture-builds` run starts every real server instead.
 */

const root = path.resolve(import.meta.dirname, '../..')
const fixtures = path.join(root, 'e2e/fixtures')

/**
 * Each build that maps `convex/react` to a runtime: its entry and runtime.
 * When a server file has several such builds, each uses the pattern in the
 * `Bun.build` call that names its entry.
 */
const BUILDS = [
  {
    server: 'article-images/server.mjs',
    entry: 'article-images/page.tsx',
    runtime: 'article-images/runtime.ts',
  },
  {
    server: 'article-tips/server.mjs',
    entry: 'article-tips/page.tsx',
    runtime: 'article-tips/runtime.ts',
  },
  {
    server: 'avatar/server.mjs',
    entry: 'avatar/page.tsx',
    runtime: 'avatar/runtime.ts',
  },
  {
    server: 'nft/server.mjs',
    entry: 'nft/page.tsx',
    runtime: 'nft/runtime.ts',
  },
  {
    server: 'nft-v2/server.mjs',
    entry: 'nft-v2/page.tsx',
    runtime: 'nft-v2/runtime.ts',
  },
  {
    server: 'tab-ui/server.mjs',
    entry: 'tab-ui/dialog.tsx',
    runtime: 'tips-v2/runtime.ts',
  },
  {
    server: 'tab-ui/server.mjs',
    entry: 'tab-ui/history.tsx',
    runtime: 'tab-ui/history-runtime.ts',
  },
  {
    server: 'tips-v2/server.mjs',
    entry: 'tips-v2/page.tsx',
    runtime: 'tips-v2/runtime.ts',
  },
  {
    server: 'tips-v2/server-split.mjs',
    entry: 'tips-v2/page.tsx',
    runtime: 'tips-v2/runtime.ts',
  },
  {
    server: 'wallet/server.mjs',
    entry: 'wallet/page.tsx',
    runtime: 'wallet/runtime.ts',
  },
] as const

const CONVEX_PATTERN = /\/\^\(convex\\\/react[^\n]*?\)\$\//g
const PRODUCT_PATTERN = /filter:\s*(\/\^@\\\/[^\n]*?\$\/)/g

/** A regex literal's source, as written in the server file, as a RegExp. */
const literal = (text: string) => new RegExp(text.slice(1, -1))

function servers(): string[] {
  return readdirSync(fixtures, { withFileTypes: true })
    .filter((dir) => dir.isDirectory())
    .flatMap((dir) =>
      readdirSync(path.join(fixtures, dir.name))
        .filter((file) => /^server.*\.mjs$/.test(file))
        .map((file) => `${dir.name}/${file}`)
    )
}

type Build = (typeof BUILDS)[number]

function standIns(fixture: Build): Plugin {
  const source = readFileSync(path.join(fixtures, fixture.server), 'utf8')
  const matches = [...source.matchAll(CONVEX_PATTERN)]
  const entryName = path.basename(fixture.entry)
  // The build a pattern belongs to names its entry in the `entrypoints:`
  // nearest before it.
  const own = matches.filter((m) => {
    const before = source.slice(0, m.index)
    const at = before.lastIndexOf('entrypoints:')
    return before.slice(at, before.indexOf(']', at) + 1).includes(entryName)
  })
  const convex = (matches.length === 1 ? matches : own).map((m) =>
    literal(m[0])
  )
  if (convex.length !== 1)
    throw new Error(`${fixture.server}: no single pattern for ${entryName}`)
  const product = [...source.matchAll(PRODUCT_PATTERN)].map((m) =>
    literal(m[1]!)
  )
  const runtime = path.join(fixtures, fixture.runtime)
  return {
    name: 'fixture-stand-ins',
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (convex.some((re) => re.test(args.path))) return { path: runtime }
        if (product.some((re) => re.test(args.path)))
          return { path: args.path, external: true }
        if (/^(\.|\/|@\/)/.test(args.path)) return undefined
        return { path: args.path, external: true }
      })
    },
  }
}

describe('fixture runtimes standing in for convex/react', () => {
  it('lists every server build that maps convex/react', () => {
    const counted = servers().flatMap((server) => {
      const source = readFileSync(path.join(fixtures, server), 'utf8')
      return [...source.matchAll(CONVEX_PATTERN)].map(() => server)
    })
    expect(counted.sort()).toEqual(BUILDS.map((b) => b.server).sort())
  })

  it.each(BUILDS)(
    '$server ($entry): $runtime exports every name the bundled code imports',
    async (fixture) => {
      const result = await build({
        entryPoints: [path.join(fixtures, fixture.entry)],
        absWorkingDir: root,
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'esm',
        jsx: 'automatic',
        logLevel: 'silent',
        loader: {
          '.css': 'empty',
          '.svg': 'empty',
          '.png': 'empty',
          '.woff2': 'empty',
        },
        plugins: [standIns(fixture)],
      }).catch((error: { errors?: { text: string }[] }) => ({
        errors: error.errors ?? [{ text: String(error) }],
      }))
      expect(result.errors.map((e) => e.text)).toEqual([])
    },
    60_000
  )
})

it('build-only reports the result of its own entry on a non-default port', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'quilltip-fixture-build-'))
  const dir = path.join(cwd, 'e2e/fixtures/wallet')
  const runner = path.join(root, 'scripts/run-fixture-e2e.ts')
  const serve =
    "Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ready') })"
  const run = (entry: string) => {
    writeFileSync(path.join(dir, 'server.mjs'), entry)
    return spawnSync('bun', [runner, '--build-only', '--suite', 'wallet'], {
      cwd,
      timeout: 5_000,
      encoding: 'utf8',
    })
  }
  try {
    mkdirSync(dir, { recursive: true })
    const good = run(serve)
    expect(good.status, good.stderr).toBe(0)
    expect(good.stdout).toContain('FIXTURE-BUILD-OK wallet')
    const broken = run(
      serve + "\nawait Bun.sleep(25); throw Error('build failed')"
    )
    expect(broken.status).toBe(1)
    expect(broken.stderr).toContain('FIXTURE-BUILD-FAILED wallet')
    expect(broken.stdout).not.toContain('FIXTURE-BUILD-OK')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
