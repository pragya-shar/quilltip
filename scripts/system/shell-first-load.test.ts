import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * What the shell's first load may not hold. The balance amount's code
 * loads once the reader is signed in (shell/balanceFigure.ts), and the
 * sign-in page's address rules load with a surface that builds the link
 * (shell/signInHref.ts), and the page rename loads with the editor
 * (shell/renameAddress.ts), and the modal history's steps load with useModal
 * (system/modalHistorySteps.ts); a static import from anything the shell layout
 * reaches would put them back in every page's first load.
 */
const root = process.cwd()

/** The module paths a file imports or re-exports at run time. */
const staticImports = (file: string): string[] =>
  [
    ...readFileSync(file, 'utf8').matchAll(
      /^(?:import|export)\s[^;]*?from\s+'([^']+)'/gm
    ),
  ]
    .filter((m) => !/^(?:import|export)\s+type\s/.test(m[0]))
    .map((m) => m[1] ?? '')

const resolve = (from: string, spec: string): string | null => {
  const base = spec.startsWith('@/')
    ? path.join(root, spec.slice(2))
    : spec.startsWith('.')
      ? path.join(path.dirname(from), spec)
      : null
  if (!base) return null
  for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const candidate = base + ext
    if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate
  }
  return null
}

/** Every repository file `entry` reaches through static imports. */
function closure(entry: string): Set<string> {
  const seen = new Set<string>()
  const queue = [path.join(root, entry)]
  while (queue.length > 0) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const spec of staticImports(file)) {
      const next = resolve(file, spec)
      if (next) queue.push(next)
    }
  }
  return new Set([...seen].map((file) => path.relative(root, file)))
}

const NOT_IN_FIRST_LOAD = [
  'shell/balanceFigure.ts',
  'system/components/MoneyFigure.tsx',
  'system/money/figure.ts',
  'shell/signInHref.ts',
  'lib/auth/safeReturnPath.ts',
  'shell/renameAddress.ts',
  'system/modalHistorySteps.ts',
  'shell/DeferredAnalyticsShell.tsx',
  'components/analytics/ShellAnalyticsConsent.tsx',
  'lib/tip/legacyTipStorage.ts',
]

describe('the shell’s first load', () => {
  const reached = closure('app/(app)/layout.tsx')

  it('reaches the balance item, the sign-in sheet’s opener and the leaving flag', () => {
    expect(reached).toContain('shell/BalanceItem.tsx')
    expect(reached).toContain('shell/openSignIn.ts')
    expect(reached).toContain('shell/address.ts')
  })

  it('holds none of the balance amount’s code, the sign-in address rules or the page rename', () => {
    expect(NOT_IN_FIRST_LOAD.filter((file) => reached.has(file))).toEqual([])
  })

  it('defines replaceAddressInView in none of the files it reaches', () => {
    const defines = [...reached].filter((file) =>
      /\bfunction replaceAddressInView\b|\breplaceAddressInView\s*=/.test(
        readFileSync(path.join(root, file), 'utf8')
      )
    )
    expect(defines).toEqual([])
  })
})

describe('the article’s first load', () => {
  const reached = closure('components/read/ArticleIsland.tsx')

  it('says the amounts and links to sign-in without the figure or the address rules', () => {
    expect(reached).toContain('system/components/AmountPicks.tsx')
    expect(reached).toContain('shell/signInAddress.ts')
    expect(
      [
        'system/money/figure.ts',
        'shell/signInHref.ts',
        'lib/auth/safeReturnPath.ts',
        'lib/tip/legacyTipStorage.ts',
      ].filter((file) => reached.has(file))
    ).toEqual([])
  })
})
