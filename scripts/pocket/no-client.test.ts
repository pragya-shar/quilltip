// @vitest-environment happy-dom
/**
 * The balance on a page with no backend client: it reads nothing, shows the
 * shell's own figure with what is not here yet, and throws nothing.
 */
import { act, createElement as h, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { PocketContent } from '@/components/pocket/PocketContent'
import { PocketPage } from '@/components/pocket/PocketPage'
import { BalanceSourceContext, type BalanceReading } from '@/shell/balance'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// Styles play no part here, and the unit config does not load CSS.
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/pocket/money/addMoney.css', () => ({}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/pocket',
  useRouter: () => ({ push: () => {} }),
}))

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
})

/** Draws it with no `ConvexProvider` around it. */
async function draw(Content: ComponentType, reading: BalanceReading) {
  const el = document.createElement('div')
  document.body.append(el)
  const thrown: unknown[] = []
  root = createRoot(el, { onUncaughtError: (error) => thrown.push(error) })
  await act(async () =>
    root!.render(
      h(BalanceSourceContext.Provider, { value: () => reading }, h(Content))
    )
  )
  expect(thrown).toEqual([])
  return el
}

for (const [where, Content] of [
  ['the sheet and the panel', PocketContent],
  ['its page', PocketPage],
] as const) {
  it(`${where}: the shell's figure, and what is not here yet`, async () => {
    const el = await draw(Content, {
      auth: 'signed-in',
      available: { cents: 1840, display: '$18.40' },
      status: 'ready',
    })
    expect(el.querySelector('[data-wired="false"]')).not.toBeNull()
    expect(el.textContent).toContain('Ready to tip')
    expect(el.textContent).toContain('$18.40')
    expect(el.textContent).toContain('Your tips and earnings are not here yet')
  })

  it(`${where}: signed out, the way to sign in`, async () => {
    const el = await draw(Content, {
      auth: 'signed-out',
      available: null,
      status: 'unavailable',
    })
    expect(el.textContent).toContain('Sign in to see your balance')
  })
}
