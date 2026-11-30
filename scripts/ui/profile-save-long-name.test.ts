// @vitest-environment happy-dom
/**
 * The profile settings form (#953): an account whose name was stored when
 * sign-up allowed 80 characters can still save its bio. The form checks and
 * sends only the fields that changed; a changed name is still held to 50.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const sent = vi.hoisted(() => ({ calls: [] as unknown[] }))

vi.mock('convex/react', () => ({
  useMutation: () => {
    const mutate = async (args: unknown) => {
      sent.calls.push(args)
      return null
    }
    return Object.assign(mutate, { withOptimisticUpdate: () => mutate })
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const { ProfileDetailsForm } =
  await import('../../components/settings/ProfileDetailsForm')

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const LONG_NAME = 'An earlier name '.repeat(5).trim() // 79 characters
let root: Root
let container: HTMLElement

beforeEach(() => {
  sent.calls = []
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function mount(initialName: string, initialBio = '') {
  await act(async () =>
    root.render(createElement(ProfileDetailsForm, { initialName, initialBio }))
  )
}

/** Types into a controlled field as the browser does. */
async function type(selector: string, value: string) {
  const field = container.querySelector(selector) as
    | HTMLInputElement
    | HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(field),
    'value'
  )!.set!
  await act(async () => {
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function save() {
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

const errorText = () =>
  [...container.querySelectorAll('.settings-error')].map((e) => e.textContent)

describe('profile settings with a name stored before the single limit', () => {
  test('the stored name is above the limit', () => {
    expect(LONG_NAME.length).toBeGreaterThan(50)
    expect(LONG_NAME.length).toBeLessThanOrEqual(80)
  })

  test('saving the bio sends the bio only, with no name error', async () => {
    await mount(LONG_NAME)
    await type('#settings-bio', 'I write about slow reading.')
    await save()
    expect(errorText()).toEqual([])
    expect(sent.calls).toEqual([{ bio: 'I write about slow reading.' }])
  })

  test('a changed name is still held to the limit, and nothing is sent', async () => {
    await mount(LONG_NAME)
    await type('#settings-name', 'n'.repeat(51))
    await save()
    expect(errorText()).toEqual(['Display name can be up to 50 characters.'])
    expect(sent.calls).toEqual([])
  })

  test('a shortened name is sent with the changed bio', async () => {
    await mount(LONG_NAME, 'Old bio')
    await type('#settings-name', 'A shorter name')
    await type('#settings-bio', 'New bio')
    await save()
    expect(sent.calls).toEqual([{ name: 'A shorter name', bio: 'New bio' }])
  })

  test('a second save sends only what changed since the first', async () => {
    await mount('Reader', 'Old bio')
    await type('#settings-bio', 'New bio')
    await save()
    await type('#settings-name', 'Reader Two')
    await save()
    expect(sent.calls).toEqual([{ bio: 'New bio' }, { name: 'Reader Two' }])
  })

  test('with nothing changed, nothing is sent', async () => {
    await mount(LONG_NAME, 'Old bio')
    await save()
    expect(errorText()).toEqual([])
    expect(sent.calls).toEqual([])
  })
})
