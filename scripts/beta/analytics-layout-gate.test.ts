// @vitest-environment node
/**
 * Layout analytics gate: proves AppRootLayout mounts nothing in AppShell's
 * `afterMain` slot unless BOTH the literal build-time flag
 * (`NEXT_PUBLIC_ANALYTICS_ENABLED === 'true'`) AND the server relay config
 * (`analyticsServerKey() !== null`) hold.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { ReactElement } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
}))
vi.mock('@/system/system.css', () => ({}))
vi.mock('@/shell/shell.css', () => ({}))
vi.mock('@/system/fonts', () => ({
  readingFace: { variable: 'font-read' },
  readingFaceStyle: {},
  readingFaceUpgradeData: '',
  readingItalicFace: { variable: 'font-italic' },
}))
vi.mock('@/system/components/ToastRegion', () => ({
  ToastRegion: () => null,
}))
vi.mock('@/shell/AppProviders', () => ({
  AppProviders: ({ children }: { children?: unknown }) => children,
}))
const { MockAppShell } = vi.hoisted(() => ({ MockAppShell: () => null }))

vi.mock('@/shell/AppShell', () => ({
  AppShell: MockAppShell,
}))
vi.mock('@/shell/DeferredPaymentsShell', () => ({
  DeferredPaymentsShell: () => null,
}))
vi.mock('@/shell/PaymentsSlot', () => ({
  PaymentsSlot: ({ children }: { children?: unknown }) => children,
}))
vi.mock('@/shell/SheetHost', () => ({
  SheetHost: () => null,
}))

type AnyElement = ReactElement<Record<string, unknown>>

function findAppShell(node: unknown, AppShellType: unknown): AnyElement | null {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findAppShell(item, AppShellType)
      if (found) return found
    }
    return null
  }
  const el = node as AnyElement
  if (el.type === AppShellType) return el
  return findAppShell(el.props?.children, AppShellType)
}

async function renderLayoutAfterMain(): Promise<unknown> {
  vi.resetModules()
  const { default: AppRootLayout } = await import('../../app/(app)/layout')
  const tree = await AppRootLayout({ children: null })
  const shell = findAppShell(tree, MockAppShell)
  expect(shell).not.toBeNull()
  return shell?.props.afterMain
}

afterEach(() => {
  vi.unstubAllEnvs()
})

test('next.config.ts defines NEXT_PUBLIC_ANALYTICS_ENABLED as a build constant even when unset', async () => {
  const prevFlag = process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
  const prevFirstTip = process.env.NEXT_PUBLIC_FIRST_TIP
  delete process.env.NEXT_PUBLIC_FIRST_TIP
  try {
    // Unset -> '' so Next.js/Turbopack folds the off branch away at build time.
    delete process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
    vi.resetModules()
    const unsetConfig = (await import('../../next.config')).default
    expect(unsetConfig.env?.NEXT_PUBLIC_ANALYTICS_ENABLED).toBe('')

    process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = 'false'
    vi.resetModules()
    const falseConfig = (await import('../../next.config')).default
    expect(falseConfig.env?.NEXT_PUBLIC_ANALYTICS_ENABLED).toBe('false')

    process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = 'true'
    vi.resetModules()
    const trueConfig = (await import('../../next.config')).default
    expect(trueConfig.env?.NEXT_PUBLIC_ANALYTICS_ENABLED).toBe('true')
  } finally {
    if (prevFlag === undefined) delete process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
    else process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = prevFlag
    if (prevFirstTip === undefined) delete process.env.NEXT_PUBLIC_FIRST_TIP
    else process.env.NEXT_PUBLIC_FIRST_TIP = prevFirstTip
  }
})

test('layout keeps the literal build-time flag gate before analyticsServerKey', () => {
  const source = readFileSync(
    path.resolve(__dirname, '../../app/(app)/layout.tsx'),
    'utf8'
  )
  expect(source).toMatch(
    /process\.env\.NEXT_PUBLIC_ANALYTICS_ENABLED === 'true'\s*&&\s*analyticsServerKey\(\) !== null/
  )
})

test('omits afterMain when NEXT_PUBLIC_ANALYTICS_ENABLED is unset or not "true", even with a server key set', async () => {
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test_key')
  vi.stubEnv('ANALYTICS_REGION', 'eu')
  vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')

  // Explicitly unset (undefined).
  const previous = process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
  delete process.env.NEXT_PUBLIC_ANALYTICS_ENABLED
  try {
    expect(await renderLayoutAfterMain(), 'flag=undefined').toBe(undefined)
  } finally {
    if (previous !== undefined) {
      process.env.NEXT_PUBLIC_ANALYTICS_ENABLED = previous
    }
  }

  for (const flag of ['', 'false', 'TRUE', '1', ' true']) {
    vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', flag)
    expect(await renderLayoutAfterMain(), `flag=${JSON.stringify(flag)}`).toBe(
      undefined
    )
  }
})

test('omits afterMain when the build-time flag is "true" but the server key or region is invalid', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')

  // Missing key.
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', '')
  vi.stubEnv('ANALYTICS_REGION', 'eu')
  vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')
  expect(await renderLayoutAfterMain()).toBe(undefined)

  // Whitespace-only key.
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', '   ')
  expect(await renderLayoutAfterMain()).toBe(undefined)

  // Non-EU region with key set.
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test_key')
  vi.stubEnv('ANALYTICS_REGION', 'us')
  expect(await renderLayoutAfterMain()).toBe(undefined)

  // Mismatched host with EU region and key set.
  vi.stubEnv('ANALYTICS_REGION', 'eu')
  vi.stubEnv('ANALYTICS_POSTHOG_HOST', 'https://us.i.posthog.com')
  expect(await renderLayoutAfterMain()).toBe(undefined)
})

test('mounts DeferredAnalyticsShell in afterMain only when both the flag and server config are valid', async () => {
  vi.stubEnv('NEXT_PUBLIC_ANALYTICS_ENABLED', 'true')
  vi.stubEnv('ANALYTICS_POSTHOG_KEY', 'phc_test_key')
  vi.stubEnv('ANALYTICS_REGION', 'eu')
  vi.stubEnv('ANALYTICS_POSTHOG_HOST', '')

  const afterMain = (await renderLayoutAfterMain()) as AnyElement | undefined
  expect(afterMain).toBeDefined()
  expect(typeof afterMain?.type).toBe('function')
  expect((afterMain?.type as { name?: string }).name).toBe(
    'DeferredAnalyticsShell'
  )
})
