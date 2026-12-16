// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { keyScrollsPage, onPageScrollbar } from '@/shell/headerOnScroll'

function make(html: string): Element {
  document.body.innerHTML = html
  return document.querySelector('[data-t]')!
}

describe('which keys scroll the page', () => {
  it('a key on the page or a link scrolls it', () => {
    expect(keyScrollsPage(document.body, 'ArrowDown', false)).toBe(true)
    expect(keyScrollsPage(make('<p data-t>Text</p>'), 'PageUp', false)).toBe(
      true
    )
    // Space on a link scrolls the page; a link is not pressed by Space.
    expect(keyScrollsPage(make('<a href="/" data-t>A</a>'), ' ', false)).toBe(
      true
    )
    expect(keyScrollsPage(null, 'End', false)).toBe(true)
  })

  it('a key a script already handled does not', () => {
    expect(keyScrollsPage(document.body, 'ArrowDown', true)).toBe(false)
  })

  it.each([
    ['a text field', '<input data-t>'],
    ['a checkbox', '<input type="checkbox" data-t>'],
    ['a text area', '<textarea data-t></textarea>'],
    ['a select', '<select data-t><option>One</option></select>'],
    ['the editor', '<div contenteditable data-t>Words</div>'],
    [
      'text inside the editor',
      '<div contenteditable><p data-t>Words</p></div>',
    ],
    ['a slider', '<div role="slider" data-t></div>'],
    [
      'a list of choices',
      '<div role="listbox"><div role="option" data-t></div></div>',
    ],
    ['a menu', '<div role="menu"><div role="menuitem" data-t></div></div>'],
    [
      'a radio group',
      '<div role="radiogroup"><span role="radio" data-t></span></div>',
    ],
    ['tabs', '<div role="tablist"><button role="tab" data-t></button></div>'],
  ])('%s keeps its keys: arrows and Space do not scroll', (_, html) => {
    const target = make(html)
    for (const key of ['ArrowUp', 'ArrowDown', ' ', 'Home', 'End'])
      expect(keyScrollsPage(target, key, false), key).toBe(false)
  })

  it('a non-editable region is the page again', () => {
    const target = make('<div contenteditable="false"><p data-t>Read</p></div>')
    expect(keyScrollsPage(target, 'ArrowDown', false)).toBe(true)
  })

  it.each([
    ['a button', '<button data-t>Go</button>'],
    ['a disclosure', '<details><summary data-t>More</summary></details>'],
    ['a switch', '<span role="switch" data-t></span>'],
  ])('Space presses %s, and its arrows still scroll', (_, html) => {
    const target = make(html)
    expect(keyScrollsPage(target, ' ', false)).toBe(false)
    expect(keyScrollsPage(target, 'ArrowDown', false)).toBe(true)
  })
})

describe('a press on the page’s scrollbar', () => {
  const root = { clientWidth: 1425, clientHeight: 900 }
  it('is beside the page: right of its width, or below its height', () => {
    expect(
      onPageScrollbar({ target: root, clientX: 1430, clientY: 300 }, root)
    ).toBe(true)
    expect(
      onPageScrollbar({ target: root, clientX: 300, clientY: 905 }, root)
    ).toBe(true)
  })
  it('is not a press on the page, nor on anything in it', () => {
    expect(
      onPageScrollbar({ target: root, clientX: 1400, clientY: 300 }, root)
    ).toBe(false)
    expect(
      onPageScrollbar({ target: {}, clientX: 1430, clientY: 300 }, root)
    ).toBe(false)
  })
})
