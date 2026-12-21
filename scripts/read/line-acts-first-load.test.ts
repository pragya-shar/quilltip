import { build, type Metafile } from 'esbuild'
import { describe, expect, it } from 'vitest'

/**
 * A chosen line's Keep and Share (`components/read/LineActs.tsx`), Keep's
 * button and its mutations are not in the first load of the article page
 * or the writer page: the bar loads them as one part (`lineActsPart.ts`).
 * Walks each route's files (its segment's layouts, error screen and
 * not-found pages, and its page) as a bundler does, with
 * packages left out, following static imports only, and fails if any of
 * the part's modules is reached that way: one more static importer would
 * put it back in the first load.
 */
/** What every route of the segment can draw: its layouts, its error screen
 * (a client file in each route's first load) and its not-found page. */
const SEGMENT = [
  'app/(app)/layout.tsx',
  'app/(app)/(public)/layout.tsx',
  'app/(app)/error.tsx',
  'app/(app)/not-found.tsx',
]
const ROUTES = [
  ['/[username]/[slug]', ['app/(app)/(public)/[username]/[slug]/page.tsx']],
  [
    '/[username]',
    [
      'app/(app)/(public)/[username]/(writer)/page.tsx',
      'app/(app)/(public)/[username]/(writer)/not-found.tsx',
    ],
  ],
] as const
/** The part's modules: none may be reached by a static import. */
const PART = [
  'components/read/LineActs.tsx',
  'system/components/KeepButton.tsx',
  'hooks/passages/usePassageActions.ts',
  'components/read/ShareLineButton.tsx',
]
/** Modules each walk must see statically, so an absence means something. */
const SEEN = ['components/read/TipBar.tsx', 'components/read/ReaderIsland.tsx']

async function metafile(entries: string[]): Promise<Metafile> {
  const result = await build({
    entryPoints: entries,
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    alias: { '@': '.' },
    packages: 'external',
    outdir: 'out',
    loader: {
      '.css': 'empty',
      '.woff2': 'empty',
      '.svg': 'empty',
      '.png': 'empty',
    },
    logLevel: 'silent',
  })
  return result.metafile
}

/** The files reached from `entries` by static imports alone. */
function staticallyReached(meta: Metafile, entries: string[]): Set<string> {
  const reached = new Set<string>()
  const next = [...entries]
  while (next.length > 0) {
    const file = next.pop()!
    if (reached.has(file)) continue
    reached.add(file)
    for (const edge of meta.inputs[file]?.imports ?? []) {
      if (edge.external || edge.kind === 'dynamic-import') continue
      next.push(edge.path)
    }
  }
  return reached
}

describe("a chosen line's Keep and Share are not in a page's first load", () => {
  it.each(ROUTES)(
    '%s',
    async (_route, files) => {
      const entries = [...SEGMENT, ...files]
      const meta = await metafile(entries)
      const reached = staticallyReached(meta, entries)
      for (const file of SEEN) expect(reached, file).toContain(file)
      expect(PART.filter((file) => reached.has(file))).toEqual([])
      // Still bundled, behind the part's dynamic import: the bar draws it.
      expect(reached).toContain('components/read/lineActsPart.ts')
      expect(Object.keys(meta.inputs)).toContain('components/read/LineActs.tsx')
    },
    60_000
  )
})
