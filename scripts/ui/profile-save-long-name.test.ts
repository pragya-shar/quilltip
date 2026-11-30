// @vitest-environment happy-dom
/**
 * The profile settings form (#953). It compares each field with the live
 * values of the account and sends only what differs:
 * - an account whose name was stored when sign-up allowed 80 characters can
 *   still save its bio, and a changed name is still held to 50;
 * - when the row changes elsewhere, an unedited field follows it, an edited
 *   field keeps the edit, and a save writes what the form shows.
 * The live values are a stand-in row that the mutation updates, passed back
 * as props, as the profile query does.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
  calls: [] as Record<string, string>[],
  live: { name: '', bio: '' },
  toasts: [] as string[],
  // When set, a save waits for it: the save is in flight.
  gate: null as Promise<void> | null,
}))

vi.mock('convex/react', () => ({
  useMutation: () => {
    const mutate = async (args: Record<string, string>) => {
      state.calls.push(args)
      if (state.gate) await state.gate
      state.live = {
        name: args.name?.trim() ?? state.live.name,
        bio: args.bio?.trim() ?? state.live.bio,
      }
      return null
    }
    return Object.assign(mutate, { withOptimisticUpdate: () => mutate })
  },
}))
vi.mock('sonner', () => ({
  toast: Object.assign((m: string) => state.toasts.push(m), {
    success: (m: string) => state.toasts.push(`success: ${m}`),
    error: (m: string) => state.toasts.push(`error: ${m}`),
  }),
}))

const { ProfileDetailsForm, withProfileUpdate } =
  await import('../../components/settings/ProfileDetailsForm')

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const LONG_NAME = 'An earlier name '.repeat(5).trim() // 79 characters
let root: Root
let container: HTMLElement

beforeEach(() => {
  state.calls = []
  state.toasts = []
  state.gate = null
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

/** Renders the form with the live row, as the settings page does. */
async function render() {
  await act(async () =>
    root.render(
      createElement(ProfileDetailsForm, {
        initialName: state.live.name,
        initialBio: state.live.bio,
      })
    )
  )
}

async function mount(name: string, bio = '') {
  state.live = { name, bio }
  await render()
}

/** The row changes elsewhere (another tab or device). */
async function changeElsewhere(row: Partial<typeof state.live>) {
  state.live = { ...state.live, ...row }
  await render()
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

/** Submits, then passes the live row back, as the query would. */
async function save() {
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await render()
}

const shown = (selector: string) =>
  (container.querySelector(selector) as HTMLInputElement).value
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
    expect(state.calls).toEqual([{ bio: 'I write about slow reading.' }])
    expect(state.toasts).toEqual(['success: Profile saved'])
  })

  test('spaces around the unchanged long name do not count as a change', async () => {
    await mount(LONG_NAME)
    await type('#settings-name', `  ${LONG_NAME}  `)
    await type('#settings-bio', 'New bio')
    await save()
    expect(errorText()).toEqual([])
    expect(state.calls).toEqual([{ bio: 'New bio' }])
  })

  test('a changed name is still held to the limit, and nothing is sent', async () => {
    await mount(LONG_NAME)
    await type('#settings-name', 'n'.repeat(51))
    await save()
    expect(errorText()).toEqual(['Display name can be up to 50 characters.'])
    expect(state.calls).toEqual([])
  })

  test('a changed bio is held to its limit on the field, and nothing is sent', async () => {
    await mount('Reader')
    await type('#settings-bio', 'b'.repeat(501))
    await save()
    expect(errorText()).toEqual(['Bio can be up to 500 characters.'])
    expect(state.calls).toEqual([])
  })

  test('a shortened name is sent with the changed bio', async () => {
    await mount(LONG_NAME, 'Old bio')
    await type('#settings-name', 'A shorter name')
    await type('#settings-bio', 'New bio')
    await save()
    expect(state.calls).toEqual([{ name: 'A shorter name', bio: 'New bio' }])
  })

  test('after a name save, a bio save sends the bio only', async () => {
    await mount('Reader', 'Old bio')
    await type('#settings-name', 'Reader Two')
    await save()
    await type('#settings-bio', 'New bio')
    await save()
    expect(state.calls).toEqual([{ name: 'Reader Two' }, { bio: 'New bio' }])
  })

  test('a bio that differs only by spaces around it is not a change', async () => {
    await mount('Reader', 'Old bio')
    await type('#settings-bio', '   Old bio  ')
    await save()
    expect(state.calls).toEqual([])
    expect(state.toasts).toEqual(['No changes to save'])
  })

  test('text typed while a save runs stays, and the next save sends it', async () => {
    await mount('Reader', 'Old bio')
    let release!: () => void
    state.gate = new Promise<void>((resolve) => (release = resolve))
    await type('#settings-bio', 'First')
    // Submit; the save waits at the gate.
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(state.calls).toEqual([{ bio: 'First' }])
    await type('#settings-bio', 'First, and more')
    await act(async () => {
      release()
      await state.gate
    })
    state.gate = null
    await render()
    expect(shown('#settings-bio')).toBe('First, and more')
    await save()
    expect(state.calls).toEqual([{ bio: 'First' }, { bio: 'First, and more' }])
  })

  test('with nothing changed, nothing is sent and the form says so', async () => {
    await mount(LONG_NAME, 'Old bio')
    await save()
    expect(errorText()).toEqual([])
    expect(state.calls).toEqual([])
    expect(state.toasts).toEqual(['No changes to save'])
  })
})

describe('profile settings when the row changes elsewhere', () => {
  test('an unedited field follows the live value', async () => {
    await mount('Reader', 'bio three')
    await changeElsewhere({ bio: 'from the other tab', name: 'Changed' })
    expect(shown('#settings-bio')).toBe('from the other tab')
    expect(shown('#settings-name')).toBe('Changed')
  })

  test('saving the bio shown before writes it', async () => {
    await mount('Reader', 'bio three')
    await type('#settings-bio', 'a draft')
    await changeElsewhere({ bio: 'from the other tab' })
    await type('#settings-bio', 'bio three')
    await save()
    expect(state.calls).toEqual([{ bio: 'bio three' }])
    expect(state.live.bio).toBe('bio three')
    expect(state.toasts).toEqual(['success: Profile saved'])
  })

  test('saving the name shown before writes it', async () => {
    await mount('Shorter Name', 'Bio')
    await changeElsewhere({ name: 'Changed Elsewhere' })
    await type('#settings-name', 'Shorter Name')
    await save()
    expect(state.calls).toEqual([{ name: 'Shorter Name' }])
    expect(state.live.name).toBe('Shorter Name')
  })

  test('after a save, the fields follow the live values again', async () => {
    await mount('Reader', 'Old bio')
    await type('#settings-bio', '  New bio  ')
    await save()
    expect(shown('#settings-bio')).toBe('New bio')
    await changeElsewhere({ bio: 'from the other tab' })
    expect(shown('#settings-bio')).toBe('from the other tab')
  })

  test('an edited field keeps the edit and sends it', async () => {
    await mount('Reader', 'Old bio')
    await type('#settings-bio', 'my edit')
    await changeElsewhere({ bio: 'from the other tab' })
    expect(shown('#settings-bio')).toBe('my edit')
    await save()
    expect(state.calls).toEqual([{ bio: 'my edit' }])
  })

  test('a field typed back to the live value is not sent, and the form says so', async () => {
    await mount('Reader', 'Old bio')
    await changeElsewhere({ bio: 'from the other tab' })
    await type('#settings-bio', 'from the other tab')
    await save()
    expect(state.calls).toEqual([])
    expect(state.toasts).toEqual(['No changes to save'])
  })
})

describe('the optimistic profile update', () => {
  const account = { _id: 'u1', name: 'Reader', bio: 'Old bio', username: 'r' }

  test('a bio-only save keeps the name', () => {
    expect(withProfileUpdate(account, { bio: '  New bio ' })).toEqual({
      ...account,
      bio: 'New bio',
    })
  })

  test('a name-only save keeps the bio', () => {
    expect(withProfileUpdate(account, { name: ' Reader Two ' })).toEqual({
      ...account,
      name: 'Reader Two',
    })
  })

  test('an empty bio removes it', () => {
    expect(withProfileUpdate(account, { bio: '   ' }).bio).toBeUndefined()
  })
})
