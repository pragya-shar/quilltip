// First-load JavaScript of the measured routes: what the browser must fetch
// before a page can hydrate. Used by scripts/perf/first-load-budget.ts.
//
// Two build outputs are read:
// - `.next/diagnostics/route-bundle-stats.json`, written by `next build`:
//   the first-load chunk files of each route. Their gzip size is the budget.
// - `.next/diagnostics/analyze/data/<route>/analyze.data`, written by
//   `next experimental-analyze --output`: which source modules each chunk
//   holds. Used to refuse modules that must load only on demand.
import { gzipSync } from 'zlib'
import { FIRST_LOAD_ENTRIES, SURFACE_FIRST_LOAD } from './routes'
import type { FirstLoadAccount } from './routes/types'
import { LEGACY_FIRST_LOAD } from './routes/legacy'

/** Legacy routes still measured: they load the legacy layout's payments
 * shell, the shell's routes never do. */
const LEGACY_ROUTES = LEGACY_FIRST_LOAD.filter((entry) =>
  FIRST_LOAD_ENTRIES.includes(entry)
).map((entry) => entry.route)

/** The routes whose first load is budgeted, as Next.js names them: the
 * legacy ones not yet replaced and every package's (scripts/perf/routes). */
export const FIRST_LOAD_ROUTES: readonly string[] = FIRST_LOAD_ENTRIES.map(
  (entry) => entry.route
)
export type FirstLoadRoute = string

/**
 * Gzip budget for each route's first-load JavaScript, in KB (1024 bytes).
 * Each is the measured size plus about 2 KB, so removing a lazy boundary or a
 * few KB of growth fails; raise a budget in the change that needs it. See
 * docs/performance/page-load.md.
 */
export const FIRST_LOAD_BUDGET_KB: Record<FirstLoadRoute, number> =
  Object.fromEntries(
    FIRST_LOAD_ENTRIES.map((entry) => [entry.route, entry.budgetKb])
  )

/** The routes whose budget has an account (scripts/perf/routes/types.ts). */
export const FIRST_LOAD_ACCOUNTS: Record<string, FirstLoadAccount> =
  Object.fromEntries(
    SURFACE_FIRST_LOAD.flatMap((entry) =>
      entry.account ? [[entry.route, entry.account]] : []
    )
  )

/**
 * Modules that must never be in the first load of these routes. Wallet, SDK
 * and contract code loads when a reader starts a payment flow, and the editor
 * loads after the article has rendered. Each entry matches the module's full
 * source path as the analyzer reports it.
 */
export const FORBIDDEN_FIRST_LOAD_MODULES: {
  label: string
  pattern: RegExp
  /** Routes that may load these modules (their own page). */
  allowedOn?: readonly string[]
  /** When set, the rule applies only while this returns true. */
  when?: () => boolean
}[] = [
  { label: 'Stellar SDK (@stellar/*)', pattern: pkg('@stellar/[^/]+') },
  {
    label: 'Stellar Wallets Kit (@creit.tech/*)',
    pattern: pkg('@creit\\.tech/[^/]+'),
  },
  {
    label: 'wallet connectors',
    pattern: pkg(
      '(?:@walletconnect|@reown|@ledgerhq|@trezor|@albedo-link|@hot-wallet|@lobstrco|@ngneat)/[^/]+'
    ),
  },
  {
    label: 'IndexedDB libraries',
    pattern: pkg('(?:idb|idb-keyval|dexie)'),
  },
  {
    label: 'Arweave upload code',
    pattern: pkg('(?:@ardrive/[^/]+|arweave)'),
  },
  {
    label: 'editor (Tiptap, ProseMirror)',
    pattern: pkg('(?:@tiptap/[^/]+|prosemirror-[^/]+)'),
  },
  {
    // The balance's content loads when its sheet or panel opens
    // (shell/pocket/loadPocket.ts), never with a page.
    label: 'the balance sheet (components/pocket)',
    pattern: /\[project\]\/components\/pocket\//,
    // The balance's own page loads it; it is measured against the
    // signed-in budget there (scripts/perf/routes/pocket.ts).
    allowedOn: ['/pocket'],
  },
  {
    // The shell reads the money layer's state (lib/payments/store, types
    // only besides) and loads its payments shell after hydration
    // (shell/DeferredPaymentsShell.tsx): no other payments code in a first
    // load. The legacy layout mounts the payments shell directly.
    label: 'payments code beyond its store (lib/payments, components/payments)',
    pattern:
      /\[project\]\/(?:components\/payments\/|lib\/payments\/(?!(?:store|types)\.ts\b))/,
    allowedOn: LEGACY_ROUTES,
  },
  {
    // Sheets declared in shell/sheets load when they open.
    label: 'a lazily loaded sheet (components/<area>/sheets)',
    pattern: /\[project\]\/components\/[^/]+\/sheets\//,
  },
  {
    label: 'v2 payment code (lib/stellar/v2: bindings, wallet kit)',
    pattern: /\[project\]\/lib\/stellar\/v2\//,
  },
  {
    // A newcomer's first tip loads from its press: its sheet and flow, its
    // store and the tip bar's parts of it, on no page's first load.
    label: 'the first tip (components/newcomer, its store, the bar parts)',
    pattern:
      /\[project\]\/(?:components\/newcomer\/|shell\/(?:firstTip(?:Bar|State|Words)?\.ts|QuietRenewal\.tsx)\b|components\/read\/(?:FirstTip(?:Handoff|View)|firstTipParts)\.tsx\b)/,
  },
  {
    // The tip bar's half of a first tip: the article page only (passed by
    // components/read/ArticleIsland.tsx), never the writer page's dock.
    label: "the first tip's kit (components/read/firstTipKit)",
    pattern: /\[project\]\/components\/read\/firstTipKit\.tsx\b/,
    allowedOn: ['/[username]/[slug]'],
  },
  {
    // The tip bar loads its balance caption, with the figure, once the
    // reader is signed in (components/read/TipBar.tsx), and the balance item
    // takes it from shell/balanceFigure.ts: a static import puts it back in
    // the article and writer first loads.
    label:
      'the money figure on the article and writer pages (system/components/MoneyFigure; load it with the balance caption or from shell/balanceFigure)',
    pattern: /\[project\]\/system\/components\/Money(?:Figure|Digits)\.tsx\b/,
    allowedOn: FIRST_LOAD_ROUTES.filter(
      (route) => route !== '/[username]/[slug]' && route !== '/[username]'
    ),
  },
  {
    // The modal history's steps load with useModal (a sheet, a dialog), or
    // when the page is on a modal's entry (system/modalHistory.ts).
    label:
      "the modal history's steps on the article and writer pages (system/modalHistorySteps)",
    pattern: /\[project\]\/system\/modalHistorySteps\.ts\b/,
    allowedOn: FIRST_LOAD_ROUTES.filter(
      (route) => route !== '/[username]/[slug]' && route !== '/[username]'
    ),
  },
  {
    // Only a signed-in reader with a balance draws the tip bar's balance
    // caption: the bar loads it as a part (components/read/TipBar.tsx).
    label: "the tip bar's balance caption (components/read/BalanceCaption)",
    pattern: /\[project\]\/components\/read\/BalanceCaption\.tsx\b/,
  },
  {
    // Only a tip that was refused, found or not confirmed has words above the
    // button. They come with the failure-code table, which the money layer
    // loads, or the tip control itself (system/money/outcomeRegistry.ts).
    label:
      'the words for a refused tip on the article and writer pages (system/money/tipNote, system/money/tipOutcome; the tip control reads them from outcomeRegistry)',
    pattern: /\[project\]\/system\/money\/tip(?:Note|Outcome)\.ts\b/,
    allowedOn: FIRST_LOAD_ROUTES.filter(
      (route) => route !== '/[username]/[slug]' && route !== '/[username]'
    ),
  },
  {
    // With analytics off (default and CI), the build-time gate in
    // app/(app)/layout.tsx must eliminate the loader boundary completely so it
    // adds zero first-load bytes on every new-app route.
    label:
      'analytics shell loader while analytics is off (shell/DeferredAnalyticsShell)',
    pattern: /\[project\]\/shell\/DeferredAnalyticsShell\.tsx\b/,
    allowedOn: LEGACY_ROUTES,
    when: () => process.env.NEXT_PUBLIC_ANALYTICS_ENABLED !== 'true',
  },
  {
    // Analytics consent UI and page-speed reporting load after hydration only
    // when configured; never in a new-app route's first load.
    label: 'analytics UI (components/analytics)',
    pattern: /\[project\]\/components\/analytics\//,
    allowedOn: LEGACY_ROUTES,
  },
  {
    // Analytics helpers load only after hydration, except on /privacy where
    // AnalyticsChoice renders the browser's choice.
    label: 'analytics helpers (lib/analytics)',
    pattern: /\[project\]\/lib\/analytics\//,
    allowedOn: ['/privacy', ...LEGACY_ROUTES],
  },
  {
    // The pages take their function references from lib/convex/api:
    // `convex/_generated/api` imports `anyApi` from the `convex/server`
    // entry, which brings schemas, validators and server helpers with it.
    // The client's own `server/api.js` and its two helpers stay.
    label: "convex/server's entry (convex/_generated/api: use lib/convex/api)",
    pattern:
      /\[project\]\/convex\/_generated\/api\.js\b|node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?convex\/dist\/esm\/server\/(?:index|schema)\.js\b/,
    // No route is excepted.
  },
  {
    // Convex's published ESM folder has a package.json of its own that does
    // not say the files have no side effects, as the package's main one does.
    // The bundler reads the nearest one, so it kept the validators for pages
    // that never use them. The patch adds that one word.
    label:
      "Convex's validators, about 2 KB on every page (patches/convex@<version>.patch leaves them out: after an upgrade of convex, make the patch again for the new version)",
    pattern:
      /node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?convex\/dist\/esm\/values\/validators?\.js\b/,
    // No route is excepted.
  },
  {
    // The router asks this file for the name of one header. It is one module
    // of Next.js's build and server words, aliases and error sentences, and a
    // bundler cannot leave a part of it out. The patch gives the three files of
    // the router that name.
    label:
      "Next.js's constants, about 2 KB on every page (patches/next@<version>.patch leaves them out: after an upgrade of next, make the patch again for the new version)",
    pattern:
      /node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?next\/dist\/lib\/constants\.js\b/,
    // No route is excepted.
  },
]

/** Text that marks IndexedDB use in built code; a global name survives minification. */
export const FORBIDDEN_FIRST_LOAD_TEXT: { label: string; text: string }[] = [
  { label: 'IndexedDB access', text: 'indexedDB' },
  // Kept in the shared Convex chunk once imported anywhere: read the
  // client's `connectionState()` instead (hooks/write/passkeyTips.ts).
  {
    label: "convex/react's useConvexConnectionState",
    text: '`useConvexConnectionState`',
  },
  // Every route holds Next.js's own crash page, as the router's last fallback;
  // a page of our own is added to it and does not replace it. The patch keeps
  // its words and buttons and gives it one short style sheet.
  {
    label:
      "the long styles of Next.js's crash page, about 1 KB on every page (next/dist/client/components/builtin/error-styles.js: patches/next@<version>.patch shortens it; after an upgrade of next, make the patch again for the new version)",
    text: '--next-error-btn-secondary-border',
  },
]

function pkg(name: string): RegExp {
  // Bun installs packages under node_modules/.bun/<id>/node_modules/<name>.
  return new RegExp(`node_modules/(?:\\.bun/[^/]+/node_modules/)?${name}/`)
}

export type RouteBundleStats = {
  route: string
  firstLoadUncompressedJsBytes: number
  firstLoadChunkPaths: string[]
}[]

/** Gzip size in bytes, at the level `next start` and most CDNs serve. */
export function gzipBytes(contents: Uint8Array): number {
  return gzipSync(contents, { level: 6 }).byteLength
}

type AnalyzeHeader = {
  schema_version: number
  sources: { parent_source_index?: number | null; path: string }[]
  chunk_parts: {
    source_index: number
    output_file_index: number
    compressed_size?: number
  }[]
  output_files: { filename: string }[]
  chunk_groups: { kind: string; output_file_indices: number[] }[]
}

/**
 * The source modules in a route's first load, from the analyzer's data file.
 * The first load is the bootstrap chunk group plus every group the page needs
 * to render; `async` groups are loaded on demand and are left out.
 */
export function firstLoadModules(analyzeData: Uint8Array): {
  modules: Set<string>
  /** Compressed bytes per module, as the analyzer reports them. */
  sizes: Map<string, number>
  jsFiles: number
} {
  const view = Buffer.from(analyzeData)
  const headerLength = view.readUInt32BE(0)
  const header = JSON.parse(
    view.subarray(4, 4 + headerLength).toString('utf8')
  ) as AnalyzeHeader
  if (header.schema_version !== 1) {
    throw new Error(
      `Unknown analyzer schema_version ${header.schema_version}; update scripts/perf/first-load.ts for this Next.js version`
    )
  }
  const files = new Set<number>()
  for (const group of header.chunk_groups) {
    if (group.kind === 'async') continue
    for (const index of group.output_file_indices) {
      if (header.output_files[index]?.filename.endsWith('.js')) files.add(index)
    }
  }
  const paths = new Map<number, string>()
  const sourcePath = (index: number): string => {
    const cached = paths.get(index)
    if (cached !== undefined) return cached
    const source = header.sources[index]
    if (!source) return ''
    const parent =
      source.parent_source_index == null
        ? ''
        : sourcePath(source.parent_source_index)
    const full = parent + source.path
    paths.set(index, full)
    return full
  }
  const modules = new Set<string>()
  const sizes = new Map<string, number>()
  for (const part of header.chunk_parts) {
    if (!files.has(part.output_file_index)) continue
    const modulePath = sourcePath(part.source_index)
    modules.add(modulePath)
    sizes.set(
      modulePath,
      (sizes.get(modulePath) ?? 0) + (part.compressed_size ?? 0)
    )
  }
  return { modules, sizes, jsFiles: files.size }
}

/** The largest modules, as "KB  path" lines, to name the cause of a size failure. */
export function largestModules(
  sizes: Map<string, number>,
  count = 10
): string[] {
  return [...sizes]
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(
      ([modulePath, bytes]) =>
        `${(bytes / 1024).toFixed(1).padStart(6)} KB  ${modulePath.replace('[project]/', '')}`
    )
}

/** Forbidden modules found, as "label: module path" lines. */
export function forbiddenModules(
  modules: Iterable<string>,
  route?: string
): string[] {
  const found: string[] = []
  for (const modulePath of modules) {
    for (const {
      label,
      pattern,
      allowedOn,
      when,
    } of FORBIDDEN_FIRST_LOAD_MODULES) {
      if (when && !when()) continue
      if (route !== undefined && allowedOn?.includes(route)) continue
      if (pattern.test(modulePath)) found.push(`${label}: ${modulePath}`)
    }
  }
  return found.sort()
}

/** Forbidden text found in built chunk contents, as "label: file" lines. */
export function forbiddenText(
  chunks: { file: string; contents: string }[]
): string[] {
  const found: string[] = []
  for (const { file, contents } of chunks) {
    for (const { label, text } of FORBIDDEN_FIRST_LOAD_TEXT) {
      if (contents.includes(text)) found.push(`${label}: ${file}`)
    }
  }
  return found
}

/** The analyzer's data directory for a route (`/` is the root). */
export function analyzeDataPath(route: FirstLoadRoute): string {
  return `.next/diagnostics/analyze/data${route === '/' ? '' : route}/analyze.data`
}
