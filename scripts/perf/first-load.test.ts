import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'
import {
  FIRST_LOAD_BUDGET_KB,
  FIRST_LOAD_ROUTES,
  analyzeDataPath,
  firstLoadModules,
  forbiddenModules,
  forbiddenText,
  largestModules,
} from './first-load'

/** Builds an analyzer data file: a 4-byte header length, then JSON. */
function analyzeData(header: object): Uint8Array {
  const json = Buffer.from(JSON.stringify(header))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(json.byteLength)
  // The real file carries binary tables after the header.
  return Buffer.concat([length, json, Buffer.from([0, 1, 2, 3])])
}

const header = {
  schema_version: 1,
  sources: [
    { path: '[project]/' },
    { parent_source_index: 0, path: 'components/layout/AppNavigation.tsx' },
    {
      parent_source_index: 0,
      path: 'node_modules/.bun/@stellar+stellar-sdk@14.0.0/node_modules/@stellar/stellar-sdk/lib/index.js',
    },
    { parent_source_index: 0, path: 'components/layout/AppMobileMenu.tsx' },
    { parent_source_index: 0, path: 'lib/stellar/v2/bindings/core/client.ts' },
  ],
  output_files: [
    { filename: '[client-fs]/_next/static/chunks/boot.js' },
    { filename: '[client-fs]/_next/static/chunks/page.js' },
    { filename: '[client-fs]/_next/static/chunks/page.css' },
    { filename: '[client-fs]/_next/static/chunks/lazy.js' },
  ],
  chunk_groups: [
    { kind: 'bootstrap', output_file_indices: [0] },
    { kind: 'render_dependent', output_file_indices: [1, 2] },
    { kind: 'async', output_file_indices: [3] },
  ],
  chunk_parts: [
    { source_index: 1, output_file_index: 0, compressed_size: 2048 },
    { source_index: 2, output_file_index: 1, compressed_size: 51200 },
    { source_index: 3, output_file_index: 3 },
    { source_index: 4, output_file_index: 3 },
  ],
}

describe('firstLoadModules', () => {
  it('lists modules in bootstrap and render groups, not async ones', () => {
    const { modules, jsFiles } = firstLoadModules(analyzeData(header))
    expect(jsFiles).toBe(2)
    expect([...modules].sort()).toEqual([
      '[project]/components/layout/AppNavigation.tsx',
      '[project]/node_modules/.bun/@stellar+stellar-sdk@14.0.0/node_modules/@stellar/stellar-sdk/lib/index.js',
    ])
  })

  it('sums module sizes and names the largest for a size failure', () => {
    const { sizes } = firstLoadModules(analyzeData(header))
    expect(largestModules(sizes, 1)).toEqual([
      '  50.0 KB  node_modules/.bun/@stellar+stellar-sdk@14.0.0/node_modules/@stellar/stellar-sdk/lib/index.js',
    ])
    expect(largestModules(sizes)).toHaveLength(2)
  })

  it('refuses an analyzer format it does not know', () => {
    expect(() =>
      firstLoadModules(analyzeData({ ...header, schema_version: 2 }))
    ).toThrow(/schema_version 2/)
  })
})

describe('the first tip in a first load', () => {
  const kit =
    '[project]/components/read/firstTipKit.tsx [app-client] (ecmascript)'
  it("the kit is the article page's only: never the writer page's or any other", () => {
    expect({
      article: forbiddenModules([kit], '/[username]/[slug]'),
      writer: forbiddenModules([kit], '/[username]').length,
      search: forbiddenModules([kit], '/search').length,
    }).toEqual({ article: [], writer: 1, search: 1 })
  })

  it('the first tip itself is on no first load, the article included', () => {
    for (const path of [
      '[project]/components/newcomer/flow.ts',
      '[project]/shell/firstTip.ts',
      '[project]/shell/firstTipBar.ts',
      '[project]/shell/firstTipState.ts',
      '[project]/shell/firstTipWords.ts',
      '[project]/shell/QuietRenewal.tsx',
      '[project]/components/read/FirstTipHandoff.tsx',
      '[project]/components/read/FirstTipView.tsx',
    ])
      expect(forbiddenModules([path], '/[username]/[slug]'), path).toHaveLength(
        1
      )
    // The account slot's hold point is not the first tip.
    expect(
      forbiddenModules(['[project]/shell/figureHold.ts'], '/[username]/[slug]')
    ).toEqual([])
  })
})

describe('the money figure in a first load', () => {
  // In the order the lines come back: sorted.
  const figure = [
    '[project]/system/components/MoneyDigits.tsx [app-client] (ecmascript)',
    '[project]/system/components/MoneyFigure.tsx [app-client] (ecmascript)',
  ]
  it("is refused on the article and writer pages, whose balance line loads it late, and allowed on others' first loads", () => {
    const others = FIRST_LOAD_ROUTES.filter(
      (route) => route !== '/[username]/[slug]' && route !== '/[username]'
    )
    expect(others).toContain('/pocket')
    expect({
      article: forbiddenModules(figure, '/[username]/[slug]'),
      writer: forbiddenModules(figure, '/[username]').length,
      others: others.filter(
        (route) => forbiddenModules(figure, route).length > 0
      ),
    }).toEqual({
      article: figure.map(
        (path) =>
          `the money figure on the article and writer pages (system/components/MoneyFigure; load it with the balance caption or from shell/balanceFigure): ${path}`
      ),
      writer: 2,
      others: [],
    })
    // The figure's words stay: the amount picks read them.
    expect(
      forbiddenModules(['[project]/system/money/figure.ts'], '/[username]')
    ).toEqual([])
  })
})

describe("the tip bar's balance caption in a first load", () => {
  it('is refused on every measured route, and the bar and its other parts are not', () => {
    const caption =
      '[project]/components/read/BalanceCaption.tsx [app-client] (ecmascript)'
    expect(
      FIRST_LOAD_ROUTES.filter(
        (route) => forbiddenModules([caption], route).length !== 1
      )
    ).toEqual([])
    expect(forbiddenModules([caption], '/[username]/[slug]')).toEqual([
      `the tip bar's balance caption (components/read/BalanceCaption): ${caption}`,
    ])
    // The bar, the caption's CSS and the other read parts stay allowed.
    expect(
      forbiddenModules(
        [
          '[project]/components/read/TipBar.tsx [app-client] (ecmascript)',
          '[project]/components/read/balanceCaption.css [app-client] (css)',
          '[project]/components/read/BalanceCaptionHint.tsx [app-client] (ecmascript)',
          '[project]/shell/BalanceItem.tsx [app-client] (ecmascript)',
        ],
        '/[username]/[slug]'
      )
    ).toEqual([])
  })
})

describe("the modal history's steps in a first load", () => {
  it('are refused on the article and writer pages, and their fields and listener are not', () => {
    const steps =
      '[project]/system/modalHistorySteps.ts [app-client] (ecmascript)'
    const light = '[project]/system/modalHistory.ts [app-client] (ecmascript)'
    expect({
      article: forbiddenModules([steps, light], '/[username]/[slug]'),
      writer: forbiddenModules([steps, light], '/[username]').length,
    }).toEqual({
      article: [
        `the modal history's steps on the article and writer pages (system/modalHistorySteps): ${steps}`,
      ],
      writer: 1,
    })
  })
})

describe('forbiddenModules', () => {
  it('flags wallet, SDK, binding, IndexedDB and editor modules', () => {
    const found = forbiddenModules([
      '[project]/node_modules/.bun/@stellar+stellar-sdk@14.0.0/node_modules/@stellar/stellar-sdk/lib/index.js',
      '[project]/node_modules/@creit.tech/stellar-wallets-kit/index.mjs',
      '[project]/node_modules/@walletconnect/sign-client/dist/index.js',
      '[project]/node_modules/idb-keyval/dist/index.js',
      '[project]/node_modules/@tiptap/core/dist/index.js',
      '[project]/node_modules/prosemirror-view/dist/index.js',
      '[project]/lib/stellar/v2/bindings/core/client.ts',
      '[project]/lib/stellar/v2/wallet-kit.ts',
    ])
    expect(found).toHaveLength(8)
  })

  it('allows the modules the pages need', () => {
    expect(
      forbiddenModules([
        '[project]/node_modules/next/dist/client/app-index.js',
        '[project]/node_modules/convex/dist/esm/browser/index.js',
        '[project]/lib/stellar/config.ts',
        '[project]/lib/stellar/network.ts',
        '[project]/components/layout/AppNavigation.tsx',
        // Similar names that are not the forbidden packages.
        '[project]/node_modules/idb-wrapper-lookalike/index.js',
        '[project]/node_modules/stellar-icons/index.js',
      ])
    ).toEqual([])
  })

  it('refuses the words for a refused tip on the article and writer pages', () => {
    const money = '[project]/system/money'
    const modules = [
      `${money}/tip.ts [app-client] (ecmascript)`,
      `${money}/tipNote.ts [app-client] (ecmascript)`,
      `${money}/tipOutcome.ts [app-client] (ecmascript)`,
      `${money}/outcomeRegistry.ts [app-client] (ecmascript)`,
    ]
    for (const route of ['/[username]/[slug]', '/[username]'] as const)
      expect(forbiddenModules(modules, route), route).toHaveLength(2)
    expect(forbiddenModules(modules, '/pocket')).toEqual([])
  })

  it("refuses Convex's validators on every measured route, and names the patch that leaves them out", () => {
    const esm = '[project]/node_modules/convex/dist/esm'
    for (const route of FIRST_LOAD_ROUTES) {
      const found = forbiddenModules(
        [
          `${esm}/values/validator.js [app-client] (ecmascript)`,
          `${esm}/values/validators.js [app-client] (ecmascript)`,
          `${esm}/values/value.js [app-client] (ecmascript)`,
          `${esm}/values/errors.js [app-client] (ecmascript)`,
        ],
        route
      )
      expect(found, route).toHaveLength(2)
      expect(found[0]).toContain('patches/convex@')
    }
  })

  it("refuses Next.js's constants on every measured route, and names the patch that leaves them out", () => {
    const next = '[project]/node_modules/next/dist'
    for (const route of FIRST_LOAD_ROUTES) {
      const found = forbiddenModules(
        [
          `${next}/lib/constants.js [app-client] (ecmascript)`,
          `${next}/shared/lib/constants.js [app-client] (ecmascript)`,
          `${next}/client/components/segment-cache/cache.js [app-client] (ecmascript)`,
        ],
        route
      )
      expect(found, route).toHaveLength(1)
      expect(found[0]).toContain('patches/next@')
      expect(found[0]).toContain('dist/lib/constants.js')
    }
  })

  it("has the header's name from Next.js itself in each file that the patch keeps off those constants", () => {
    const next = 'node_modules/next/dist'
    const constants = readFileSync(`${next}/lib/constants.js`, 'utf8')
    const name = /const NEXT_NAV_DEPLOYMENT_ID_HEADER = '([^']+)'/.exec(
      constants
    )?.[1]
    expect(name, "the name in Next.js's own file").toBeTruthy()
    for (const file of [
      'router-reducer/fetch-server-response.js',
      'router-reducer/reducers/server-action-reducer.js',
      'segment-cache/cache.js',
    ]) {
      const text = readFileSync(`${next}/client/components/${file}`, 'utf8')
      expect(
        /const _constants = [^;]+;/.exec(text)?.[0],
        `${file}: patches/next@<version>.patch is not in the installed next`
      ).toBe(
        `const _constants = {\n    NEXT_NAV_DEPLOYMENT_ID_HEADER: '${name}'\n};`
      )
      // Nothing else is asked of the name that now holds one string.
      expect(new Set(text.match(/\b_constants\.\w+/g)), file).toEqual(
        new Set(['_constants.NEXT_NAV_DEPLOYMENT_ID_HEADER'])
      )
    }
  })

  it('forbids analytics UI and helpers on reading routes while allowing helpers on /privacy', () => {
    const ui =
      '[project]/components/analytics/ShellAnalyticsConsent.tsx [app-client] (ecmascript)'
    const helper =
      '[project]/lib/analytics/consent.ts [app-client] (ecmascript)'
    const loader =
      '[project]/shell/DeferredAnalyticsShell.tsx [app-client] (ecmascript)'
    expect(forbiddenModules([ui, helper], '/[username]/[slug]')).toHaveLength(2)
    expect(forbiddenModules([ui, helper], '/[username]')).toHaveLength(2)
    expect(forbiddenModules([ui, helper], '/')).toHaveLength(2)
    expect(forbiddenModules([ui], '/privacy')).toHaveLength(1)
    expect(forbiddenModules([helper], '/privacy')).toEqual([])

    // Loader boundary is forbidden on all new-app routes while analytics is off,
    // and allowed when NEXT_PUBLIC_ANALYTICS_ENABLED is explicitly 'true'.
    const previous = process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
    try {
      delete process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
      expect(forbiddenModules([loader], '/[username]/[slug]')).toHaveLength(1)
      expect(forbiddenModules([loader], '/[username]')).toHaveLength(1)
      expect(forbiddenModules([loader], '/')).toHaveLength(1)
      expect(forbiddenModules([loader], '/privacy')).toHaveLength(1)

      process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = 'false'
      expect(forbiddenModules([loader], '/[username]/[slug]')).toHaveLength(1)

      process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = 'true'
      expect(forbiddenModules([loader], '/[username]/[slug]')).toEqual([])
      expect(forbiddenModules([loader], '/[username]')).toEqual([])
    } finally {
      if (previous === undefined)
        delete process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
      else process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = previous
    }
  })
})

describe('forbiddenText', () => {
  it('flags IndexedDB access in built chunks', () => {
    expect(
      forbiddenText([
        { file: 'a.js', contents: 'let d=window.indexedDB.open("q")' },
        { file: 'b.js', contents: 'console.log(1)' },
      ])
    ).toEqual(['IndexedDB access: a.js'])
  })

  it("flags convex/react's connection-state hook, kept in every route's Convex chunk", () => {
    expect(
      forbiddenText([
        {
          file: 'c.js',
          contents:
            'throw Error("Could not find Convex client! `useConvexConnectionState` must be used")',
        },
      ])
    ).toEqual(["convex/react's useConvexConnectionState: c.js"])
  })

  it("refuses the long styles of Next.js's crash page, and names the file and the patch that shortens it", () => {
    const [found, ...more] = forbiddenText([
      {
        file: 'a.js',
        contents: 'border:"var(--next-error-btn-secondary-border)"',
      },
      { file: 'b.js', contents: 'color-scheme:light dark' },
    ])
    expect(more).toEqual([])
    expect(found).toContain('builtin/error-styles.js')
    expect(found).toContain('patches/next@')
    expect(found).toMatch(/: a\.js$/)
  })

  it('has that patch for the installed version of next, and nothing it adds is refused', () => {
    const { version } = JSON.parse(
      readFileSync('node_modules/next/package.json', 'utf8')
    ) as { version: string }
    const { patchedDependencies } = JSON.parse(
      readFileSync('package.json', 'utf8')
    ) as { patchedDependencies: Record<string, string> }
    const file = patchedDependencies[`next@${version}`]
    expect(file, `a patch for next@${version}`).toBeDefined()
    const lines = readFileSync(file!, 'utf8').split('\n')
    const side = (sign: string) =>
      lines.filter((line) => line.startsWith(sign)).join('\n')
    expect(
      forbiddenText([{ file: 'before', contents: side('-') }])
    ).toHaveLength(1)
    expect(forbiddenText([{ file: 'after', contents: side('+') }])).toEqual([])
  })
})

describe('budgets', () => {
  it('covers every measured route', () => {
    for (const route of FIRST_LOAD_ROUTES)
      expect(FIRST_LOAD_BUDGET_KB[route]).toBeGreaterThan(0)
  })

  it('finds analyzer data under the route path', () => {
    expect(analyzeDataPath('/')).toBe(
      '.next/diagnostics/analyze/data/analyze.data'
    )
    expect(analyzeDataPath('/[username]/[slug]')).toBe(
      '.next/diagnostics/analyze/data/[username]/[slug]/analyze.data'
    )
  })
})
