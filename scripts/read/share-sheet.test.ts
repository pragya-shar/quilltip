// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Share sheet of a line: opening it makes nothing; the first Share or
// Copy link press asks for the code once, waits for it at most 1.5 s, and
// falls back to the article's own link with the line's anchor.
let created: {
  resolve: (value: { code: string }) => void
  reject: (error: Error) => void
  args: unknown
}[] = []
// The unit config has no CSS pipeline.
vi.mock('@/components/read/sheets/share.css', () => ({}))
const copied: string[] = []
/** How the browser ends the next copies. */
let copy: () => Promise<boolean>
vi.mock('@/system/clipboard', () => ({
  copyText: (text: string) => {
    copied.push(text)
    return copy()
  },
}))
vi.mock('convex/react', () => ({
  useMutation: () => (args: unknown) =>
    new Promise((resolve, reject) => created.push({ resolve, reject, args })),
}))

const { default: ShareLine } =
  await import('@/components/read/sheets/ShareLine')
const {
  shareLineText,
  SHARE_LINE_NO_LINK,
  SHARE_LINE_AGAIN,
  SHARE_LINE_CHANGED,
  wordsHref,
} = await import('@/components/read/shareLine')
const { LINK_COPIED } = await import('@/system/components/CopyLinkChoice')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const props = {
  articleId: 'a1',
  contentVersion: 3,
  passage: {
    startOffset: 120,
    endOffset: 168,
    text: 'She wrote down every coin she ever gave away.',
  },
  writerName: 'Tomás Reyes',
  articleTitle: 'The ledger',
  articleHref: '/tomas/the-ledger',
}
let root: Root
let host: HTMLDivElement
let shared: ShareData[]
let articles = 0
/** What the server said of an article is known for as long as the page is
 * open, which is this whole file: a case has an article of its own. */
const anotherArticle = () => (props.articleId = `a${++articles}`)

function setShare(present: boolean) {
  Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: present
      ? (data: ShareData) => {
          shared.push(data)
          return Promise.resolve()
        }
      : undefined,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  created = []
  shared = []
  copied.length = 0
  copy = async () => true
  anotherArticle()
  setShare(true)
  history.replaceState(null, '', '/tomas/the-ledger')
  article(`<p>The ledger was green. ${props.passage.text}</p>`)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})

/** The article's text on this page. */
function article(html: string) {
  document.getElementById('read-body')?.remove()
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<div id="read-body">${html}</div>`
  )
}
const open = () =>
  act(() => root.render(createElement(ShareLine, { props, close: () => {} })))
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(name)
  )!
const settle = async () => {
  await act(async () => {
    await Promise.resolve()
  })
}

const pathOf = (code: string) => `${location.origin}/p/${code}`
const plain = () => `${location.origin}/tomas/the-ledger`
const changed = () =>
  Object.assign(new Error('refused'), { data: { code: 'LINE_CHANGED' } })
const fallback = () =>
  `${location.origin}/tomas/the-ledger#top:~:text=She%20wrote%20down%20every%20coin%20she%20ever%20gave%20away.`

describe('the words as a place', () => {
  const at = (words: string) => wordsHref('/tomas/the-ledger', words)

  it('keeps every character of the words, and no mark of its own', () => {
    for (const words of [
      'A well-known, half-read line & more.',
      'What did she say? “Nothing #1,” he wrote: 50% of it.',
      'Zażółć gęślą jaźń.',
    ]) {
      const [page, fragment] = at(words).split('#top:~:text=')
      expect(page).toBe('/tomas/the-ledger')
      expect(fragment).not.toMatch(/[-,&#]/)
      expect(decodeURIComponent(fragment!)).toBe(words)
    }
    expect(at(' two\n lines ')).toBe('/tomas/the-ledger#top:~:text=two%20lines')
  })

  it('is the article alone for words no link can hold', () => {
    expect(at('a'.repeat(900))).toContain('#top:~:text=')
    for (const words of ['a'.repeat(901), '', ' ', 'half a \ud83d'])
      expect(at(words), words.slice(0, 9)).toBe('/tomas/the-ledger')
  })
})

describe('the Share sheet of a line', () => {
  it('makes nothing as it opens, and takes presses at once', () => {
    open()
    expect(created).toHaveLength(0)
    expect(host.textContent).toContain(
      '“She wrote down every coin she ever gave away.”'
    )
    expect(host.textContent).toContain('Tomás Reyes · The ledger')
    expect(host.textContent).toContain(
      'The link opens the article at this line.'
    )
    expect(button('Share').getAttribute('aria-disabled')).toBeNull()
    expect(button('Copy link').getAttribute('aria-disabled')).toBeNull()
  })

  it('makes the code on the first Share press and shares /p/<code>', async () => {
    open()
    act(() => button('Share').click())
    expect(created).toHaveLength(1)
    expect(created[0]!.args).toEqual({
      articleId: props.articleId,
      passage: { startOffset: 120, endOffset: 168 },
      // The words and the version this page shows: the server gives no link
      // to another sentence that stands there now.
      text: 'She wrote down every coin she ever gave away.',
      contentVersion: 3,
      repeated: false,
    })
    expect(button('Share').getAttribute('aria-busy')).toBe('true')
    // A second press while it is made asks for nothing more.
    act(() => button('Share').click())
    expect(created).toHaveLength(1)
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    await settle()
    expect(shared).toEqual([
      {
        url: pathOf('abcd2345'),
        text: shareLineText(props.passage.text, props.writerName),
      },
    ])
    expect(shared[0]).not.toHaveProperty('title')
    // Ready now: a later press shares in the press, with no new code.
    act(() => button('Share').click())
    expect(shared[1]!.url).toBe(pathOf('abcd2345'))
    expect(created).toHaveLength(1)
  })

  it('shares the article link with the line’s words when no code comes', async () => {
    open()
    act(() => button('Share').click())
    created[0]!.reject(new Error('offline'))
    await settle()
    await settle()
    expect(shared[0]!.url).toBe(fallback())
  })

  it('shares the article alone, without the old words, and says so, once another sentence stands at the line’s place', async () => {
    const words = shareLineText(props.passage.text, props.writerName)
    for (const [code, url, said, data] of [
      ['LINE_CHANGED', plain(), SHARE_LINE_CHANGED, { url: plain() }],
      // Any other refusal says nothing about the line.
      ['RATE_LIMITED', fallback(), '', { url: fallback(), text: words }],
    ] as const) {
      shared = []
      copied.length = 0
      created = []
      anotherArticle()
      act(() => root.render(null))
      open()
      act(() => button('Share').click())
      created[0]!.reject(
        Object.assign(new Error('refused'), { data: { code } })
      )
      await settle()
      await settle()
      expect(shared, code).toEqual([data])
      expect(host.querySelector('[role="status"]')!.textContent).toBe(said)
      expect(host.textContent!.includes(SHARE_LINE_CHANGED), code).toBe(
        said !== ''
      )
      act(() => button('Copy link').click())
      await settle()
      expect(copied, code).toEqual([url])
      // A later press hands over the same.
      act(() => button('Share').click())
      expect(shared, code).toEqual([data, data])
      expect(created).toHaveLength(1)
    }
  })

  it('has no old words in a share, a copy or a link from when a late answer says the line changed', async () => {
    open()
    act(() => button('Share').click())
    await act(async () => {
      vi.advanceTimersByTime(1500)
      await Promise.resolve()
    })
    await settle()
    // Not known yet.
    expect(shared).toEqual([
      {
        url: fallback(),
        text: shareLineText(props.passage.text, props.writerName),
      },
    ])
    expect(host.textContent).not.toContain(SHARE_LINE_CHANGED)
    created[0]!.reject(changed())
    await settle()
    await settle()
    expect(host.querySelector('[role="status"]')!.textContent).toBe(
      SHARE_LINE_CHANGED
    )
    act(() => button('Share').click())
    expect(shared[1]).toEqual({ url: plain() })
    act(() => button('Copy link').click())
    await settle()
    expect(copied).toEqual([plain()])
    expect(created).toHaveLength(1)
  })

  it('gives no link and no words once the article is not public any more, also from a late answer', async () => {
    const gone = Object.assign(new Error('refused'), {
      data: { code: 'NOT_FOUND' },
    })
    for (const late of [false, true]) {
      shared = []
      copied.length = 0
      created = []
      anotherArticle()
      act(() => root.render(null))
      open()
      act(() => button('Share').click())
      if (late) {
        await act(async () => {
          vi.advanceTimersByTime(1500)
          await Promise.resolve()
        })
        await settle()
      }
      const before = late ? 1 : 0
      expect(shared).toHaveLength(before)
      created[0]!.reject(gone)
      await settle()
      await settle()
      expect(host.querySelector('[role="status"]')!.textContent).toBe(
        SHARE_LINE_NO_LINK
      )
      act(() => button('Share').click())
      act(() => button('Copy link').click())
      await settle()
      expect(shared).toHaveLength(before)
      expect(copied).toEqual([])
      expect(created).toHaveLength(1)
    }
  })

  it('says that the line stands twice here, and then shares no words as its place', async () => {
    const line = props.passage.text
    for (const [html, repeated] of [
      [`<p>${line}</p><p>It rained. ${line}</p>`, true],
      [`<p>${line}</p><h2>${line}</h2>`, true],
      [`<ul><li><p>${line}</p></li><li><p>${line}</p></li></ul>`, true],
      // The same words over a hard break, as the server reads them.
      [
        `<p>${line}</p><p>She wrote down<br>every coin she ever gave away.</p>`,
        true,
      ],
      // Inside a longer sentence, or in a caption, they are not the line.
      [`<p>${line}</p><p>He said: ${line}</p>`, false],
      [`<p>${line}</p><figcaption>${line}</figcaption>`, false],
      // With no text to look in, the page cannot tell.
      [null, true],
    ] as const) {
      if (html === null) document.getElementById('read-body')!.remove()
      else article(html)
      shared = []
      created = []
      act(() => root.render(null))
      open()
      act(() => button('Share').click())
      expect(created[0]!.args, html ?? 'no text').toMatchObject({ repeated })
      created[0]!.reject(new Error('offline'))
      await settle()
      await settle()
      expect(shared[0]!.url, html ?? 'no text').toBe(
        repeated ? `${location.origin}/tomas/the-ledger` : fallback()
      )
    }
  })

  it('stops waiting after 1.5 s, with the same fallback', async () => {
    open()
    act(() => button('Share').click())
    await act(async () => {
      vi.advanceTimersByTime(1500)
      await Promise.resolve()
    })
    await settle()
    expect(shared[0]!.url).toBe(fallback())
    // A code that comes later changes nothing.
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    act(() => button('Share').click())
    expect(shared[1]!.url).toBe(fallback())
  })

  it('makes the code on a Copy link press, once for both buttons', async () => {
    open()
    act(() => button('Copy link').click())
    expect(created).toHaveLength(1)
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    await settle()
    await settle()
    expect(copied).toEqual([pathOf('abcd2345')])
    act(() => button('Share').click())
    expect(shared[0]!.url).toBe(pathOf('abcd2345'))
    expect(created).toHaveLength(1)
  })

  it('has Copy link alone, as the main button, without a share sheet', () => {
    setShare(false)
    open()
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(button('Copy link').dataset.variant).toBe('primary')
  })

  it('asks for a second press when the browser refuses a share that came after the wait', async () => {
    const refusals: string[] = ['NotAllowedError']
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (data: ShareData) => {
        shared.push(data)
        const name = refusals.shift()
        return name
          ? Promise.reject(Object.assign(new Error(name), { name }))
          : Promise.resolve()
      },
    })
    open()
    act(() => button('Share').click())
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    await settle()
    await settle()
    expect(host.querySelector('[role="status"]')!.textContent).toBe(
      SHARE_LINE_AGAIN
    )
    expect(host.textContent).toContain(SHARE_LINE_AGAIN)
    // The second press shares at once, with the address made, and the
    // words go.
    act(() => button('Share').click())
    expect(shared).toHaveLength(2)
    expect(shared[1]!.url).toBe(pathOf('abcd2345'))
    expect(created).toHaveLength(1)
    expect(host.querySelector('[role="status"]')!.textContent).toBe('')
  })

  it('says that the link is another one before that it is ready, and the second press has no old words', async () => {
    const refusals: string[] = ['NotAllowedError']
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (data: ShareData) => {
        shared.push(data)
        const name = refusals.shift()
        return name
          ? Promise.reject(Object.assign(new Error(name), { name }))
          : Promise.resolve()
      },
    })
    open()
    act(() => button('Share').click())
    created[0]!.reject(changed())
    await settle()
    await settle()
    await settle()
    expect(host.querySelector('[role="status"]')!.textContent).toBe(
      SHARE_LINE_CHANGED
    )
    expect(host.textContent).not.toContain(SHARE_LINE_AGAIN)
    act(() => button('Share').click())
    expect(shared).toEqual([{ url: plain() }, { url: plain() }])
  })

  it('says nothing when the reader cancels the system sheet', async () => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: () =>
        Promise.reject(
          Object.assign(new Error('AbortError'), { name: 'AbortError' })
        ),
    })
    open()
    act(() => button('Share').click())
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    await settle()
    await settle()
    expect(host.querySelector('[role="status"]')!.textContent).toBe('')
  })

  it('never shares an address off the site, and says why', async () => {
    for (const articleHref of [
      '//evil.example/x',
      '/\\evil.example/x',
      'javascript:alert(1)',
    ]) {
      shared = []
      act(() =>
        root.render(
          createElement(ShareLine, {
            props: { ...props, articleHref },
            close: () => {},
          })
        )
      )
      act(() => button('Share').click())
      created.at(-1)!.reject(new Error('offline'))
      await settle()
      await settle()
      expect(shared, articleHref).toEqual([])
      expect(host.textContent).toContain(SHARE_LINE_NO_LINK)
      expect(host.querySelector('[role="status"]')!.textContent).toBe(
        SHARE_LINE_NO_LINK
      )
      expect(button('Share').getAttribute('aria-disabled')).toBe('true')
      expect(button('Copy link').getAttribute('aria-disabled')).toBe('true')
      // A reason, not a wait: no spinner on Copy link, however long.
      act(() => vi.advanceTimersByTime(1000))
      expect(button('Copy link').getAttribute('aria-busy')).toBeNull()
      act(() => root.render(null))
    }
  })
})

const refusedWith = (code: string) =>
  Object.assign(new Error('refused'), { data: { code } })
const waitOver = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
  await settle()
}
/** All a reader finds in the sheet: the link in the field, what is said, a
 * copied mark on the button or for a screen reader, and where the focus is. */
const inSheet = () => {
  const field = host.querySelector('input')
  const active = document.activeElement
  return {
    field: field?.value ?? null,
    said: host.querySelector('[role="status"]')!.textContent,
    marked: host.textContent!.includes(LINK_COPIED),
    focus: active === field ? 'field' : active!.textContent,
  }
}
const allSelected = () => {
  const field = host.querySelector('input')!
  return field.selectionEnd! - field.selectionStart! === field.value.length
}

describe('an answer that comes after the wait, beside a copy', () => {
  for (const [code, said, link] of [
    ['LINE_CHANGED', SHARE_LINE_CHANGED, plain],
    ['NOT_FOUND', SHARE_LINE_NO_LINK, () => null],
  ] as const) {
    const says = () => ({ field: link(), said, marked: false })
    /** A press on Copy link whose address is the fallback with the words. */
    const pressed = async () => {
      open()
      const press = button('Copy link')
      press.focus()
      act(() => press.click())
      await waitOver()
      expect(copied).toEqual([fallback()])
    }
    const answer = async () => {
      created[0]!.reject(refusedWith(code))
      await settle()
      await settle()
    }
    afterEach(() => {
      // What is on the clipboard already is left alone.
      expect(copied).toHaveLength(1)
    })

    it(`${code}: a copy already refused has the field, and the reader stays in the sheet`, async () => {
      copy = async () => false
      await pressed()
      expect(inSheet()).toEqual({
        field: fallback(),
        said: '',
        marked: false,
        focus: 'field',
      })
      await answer()
      expect(inSheet()).toEqual({
        ...says(),
        focus: link() ? 'field' : 'Copy link',
      })
      if (link()) expect(allSelected()).toBe(true)
    })

    it(`${code}: a reader who has left the field stays where they are`, async () => {
      copy = async () => false
      await pressed()
      act(() => button('Share').focus())
      await answer()
      expect(inSheet()).toEqual({ ...says(), focus: 'Share' })
    })

    it(`${code}: a copy refused after it shows no old link`, async () => {
      let end!: (worked: boolean) => void
      copy = () => new Promise((resolve) => (end = resolve))
      await pressed()
      await answer()
      end(false)
      await settle()
      expect(inSheet()).toEqual({
        ...says(),
        focus: link() ? 'field' : 'Copy link',
      })
    })

    it(`${code}: a copy that works after it is not confirmed`, async () => {
      let end!: (worked: boolean) => void
      copy = () => new Promise((resolve) => (end = resolve))
      await pressed()
      await answer()
      end(true)
      await settle()
      expect(inSheet()).toEqual({ ...says(), field: null, focus: 'Copy link' })
    })

    it(`${code}: a confirmed copy is not marked any more`, async () => {
      await pressed()
      expect(inSheet()).toMatchObject({ said: '', marked: true })
      await answer()
      expect(inSheet()).toEqual({ ...says(), field: null, focus: 'Copy link' })
    })

    it(`${code}: the sheet opened again does not go back to the old words, until the line stands again`, async () => {
      const again = async () => {
        act(() => root.render(null))
        open()
        copied.length = 0
        act(() => button('Copy link').click())
      }
      copy = async () => false
      await pressed()
      await answer()
      // It asks again, and that answer is slow.
      await again()
      expect(created).toHaveLength(2)
      await waitOver()
      expect(inSheet()).toMatchObject(says())
      expect(copied).toEqual(link() ? [link()] : [])
      // The answer wins when it comes: the line has its own link, and Share
      // takes a press.
      created[1]!.resolve({ code: 'abcd2345' })
      await settle()
      await settle()
      expect(inSheet()).toMatchObject({
        field: link() ? pathOf('abcd2345') : null,
        said: '',
      })
      act(() => button('Share').click())
      const text = shareLineText(props.passage.text, props.writerName)
      expect(shared).toEqual([{ url: pathOf('abcd2345'), text }])
      // And with nothing known, a slow answer gives the words' link again.
      await again()
      await waitOver()
      expect(inSheet()).toMatchObject({ field: fallback(), said: '' })
    })
  }
})
