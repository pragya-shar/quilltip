// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { focusArrival } from '@/system/focusRescue'

// After an in-app navigation, focus goes where a full load would start a
// screen reader: the page content. Focus the new page took itself stays.
afterEach(() => document.body.replaceChildren())

function page() {
  const main = document.createElement('main')
  main.id = 'content'
  const field = document.createElement('input')
  main.append(field)
  document.body.append(main)
  return { main, field }
}

describe('focus after an in-app navigation', () => {
  it('goes to the page content when it is nowhere', () => {
    const { main } = page()
    ;(document.activeElement as HTMLElement | null)?.blur()
    focusArrival()
    expect(document.activeElement).toBe(main)
    expect(main.tabIndex).toBe(-1)
  })

  it('goes to the page content when the old page took the focused link', () => {
    const { main } = page()
    const link = document.createElement('a')
    link.href = '/a/b'
    document.body.append(link)
    link.focus()
    link.remove()
    focusArrival()
    expect(document.activeElement).toBe(main)
  })

  it('stays where the new page put it', () => {
    const { field } = page()
    field.focus()
    focusArrival()
    expect(document.activeElement).toBe(field)
  })
})
