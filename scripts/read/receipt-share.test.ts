// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// What a receipt's Share hands over, whole: the address and the words. The
// system's share and the clipboard are stand-ins; nothing is sent.
let created: {
  resolve: (value: { code: string }) => void
  reject: (error: Error) => void
}[] = []
const copied: string[] = []
/** How the browser ends the next copies. */
let copy: () => Promise<boolean>
/** Whether the last copy, once refused, may try the browser's other way. */
let mayCopyOtherwise: () => boolean
vi.mock('@/system/clipboard', () => ({
  copyText: (text: string, canUseSelection: () => boolean) => {
    copied.push(text)
    mayCopyOtherwise = canUseSelection
    return copy()
  },
}))
vi.mock('convex/react', () => ({
  useMutation: () => () =>
    new Promise((resolve, reject) => created.push({ resolve, reject })),
}))

const { ReceiptShare } = await import('@/components/read/ReceiptShare')
const { SHARE_LINE_CHANGED, SHARE_LINE_NO_LINK } =
  await import('@/components/read/shareLine')
const { toastStore, dismissToast } = await import('@/system/toast')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type Props = Parameters<typeof ReceiptShare>[0]
const WORDS = 'She wrote down every coin she ever gave away.'
const receipt: Props = {
  article: {
    id: 'a1' as Props['article']['id'],
    href: '/tomas/the-ledger',
    title: 'The ledger',
    writer: { id: null, name: 'Tomás Reyes', firstName: 'Tomás' },
    version: { contentVersion: 3 },
  },
  line: {
    text: WORDS,
    startOffset: 120,
    endOffset: 164,
    startContainerPath: 'text.120',
    endContainerPath: 'text.164',
    via: 'tap',
    anchor: null,
  },
}

let root: Root
let host: HTMLDivElement
let shared: ShareData[]
/** The names of the errors the next shares end with. */
let ends: string[]
let articles = 0

beforeEach(() => {
  vi.useFakeTimers()
  created = []
  shared = []
  ends = []
  copied.length = 0
  copy = async () => true
  // What the server said of an article is known for as long as the page is
  // open, which is this whole file: a case has an article of its own.
  receipt.article.id = `a${++articles}` as Props['article']['id']
  for (const { id } of toastStore.get()) dismissToast(id)
  native(true)
  history.replaceState(null, '', '/tomas/the-ledger')
  document.body.innerHTML = `<div id="read-body"><p>It rained. ${WORDS}</p></div>`
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})

function native(present: boolean) {
  Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: present
      ? (data: ShareData) => {
          shared.push(data)
          const name = ends.shift()
          return name
            ? Promise.reject(Object.assign(new Error(name), { name }))
            : Promise.resolve()
        }
      : undefined,
  })
}
const open = (props: Props = receipt) =>
  act(() => root.render(createElement(ReceiptShare, props)))
const button = () => host.querySelector('button')!
const press = () => act(() => button().click())
const settle = async () => {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await Promise.resolve()
    })
}
const toasts = () => toastStore.get().map(({ title }) => title)
const refusal = (code: string) =>
  Object.assign(new Error('refused'), { data: { code } })

const plain = () => `${location.origin}/tomas/the-ledger`
const QUOTE = `“${WORDS}” Tomás Reyes on Quilltip`
const withWords = () =>
  `${plain()}#top:~:text=${encodeURIComponent(WORDS).replace(/-/g, '%2D')}`

describe('a receipt’s Share, once the line is known to have changed', () => {
  for (const [name, end] of [
    ['a share that went', ''],
    ['a cancelled share', 'AbortError'],
    ['a refused share', 'NotAllowedError'],
  ] as const)
    it(`gives the article alone, at once and again after ${name}, and says so once`, async () => {
      if (end) ends = [end, end]
      open()
      expect(button().textContent).toContain('Share this line')
      press()
      created[0]!.reject(refusal('LINE_CHANGED'))
      await settle()
      expect(shared).toEqual([{ url: plain() }])
      expect(toasts()).toEqual([SHARE_LINE_CHANGED])
      expect(button().textContent).toContain(
        end === 'NotAllowedError' ? 'Share now' : 'Share article'
      )
      press()
      await settle()
      press()
      await settle()
      expect(shared).toEqual([
        { url: plain() },
        { url: plain() },
        { url: plain() },
      ])
      expect(button().textContent).toContain('Share article')
      expect(toasts()).toEqual([SHARE_LINE_CHANGED])
      expect(created).toHaveLength(1)
    })

  it('says so only after the system’s share is gone', async () => {
    let dismiss!: () => void
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (data: ShareData) => {
        shared.push(data)
        return new Promise<void>((resolve) => (dismiss = resolve))
      },
    })
    open()
    press()
    created[0]!.reject(refusal('LINE_CHANGED'))
    await settle()
    expect(shared).toEqual([{ url: plain() }])
    expect(toasts()).toEqual([])
    dismiss()
    await settle()
    expect(toasts()).toEqual([SHARE_LINE_CHANGED])
  })

  it('copies the article’s address where there is no system share', async () => {
    native(false)
    open()
    press()
    created[0]!.reject(refusal('LINE_CHANGED'))
    await settle()
    press()
    await settle()
    expect(copied).toEqual([plain(), plain()])
    expect(toasts().sort()).toEqual(
      ['Link copied', 'Link copied', SHARE_LINE_CHANGED].sort()
    )
  })

  it('has no old words from when a late answer says so', async () => {
    ends = ['AbortError']
    open()
    press()
    await act(async () => {
      vi.advanceTimersByTime(1500)
      await Promise.resolve()
    })
    await settle()
    expect(shared).toEqual([{ url: withWords(), text: QUOTE }])
    expect(toasts()).toEqual([])
    created[0]!.reject(refusal('LINE_CHANGED'))
    await settle()
    expect(toasts()).toEqual([SHARE_LINE_CHANGED])
    expect(button().textContent).toContain('Share article')
    press()
    await settle()
    expect(shared[1]).toEqual({ url: plain() })
    expect(created).toHaveLength(1)
  })
})

it('a receipt gives no link and no words once the article is not public any more', async () => {
  open()
  press()
  created[0]!.reject(refusal('NOT_FOUND'))
  await settle()
  press()
  await settle()
  expect(shared).toEqual([])
  expect(toasts()).toEqual([SHARE_LINE_NO_LINK, SHARE_LINE_NO_LINK])
  expect(created).toHaveLength(1)
})

describe('a receipt’s other shares keep their words', () => {
  it('a line’s own address goes with the line, the same after a cancel', async () => {
    ends = ['AbortError']
    open()
    press()
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    press()
    await settle()
    const line = { url: `${location.origin}/p/abcd2345`, text: QUOTE }
    expect(shared).toEqual([line, line])
    expect(button().textContent).toContain('Share this line')
    expect(toasts()).toEqual([])
  })

  it('any other refusal says nothing about the line', async () => {
    open()
    press()
    created[0]!.reject(refusal('RATE_LIMITED'))
    await settle()
    expect(shared).toEqual([{ url: withWords(), text: QUOTE }])
    expect(toasts()).toEqual([])
  })

  it('a Library text names the Library', async () => {
    const credit = { by: 'Benjamin Franklin', library: true }
    open({ ...receipt, article: { ...receipt.article, credit } })
    press()
    created[0]!.resolve({ code: 'abcd2345' })
    await settle()
    expect(shared[0]!.text).toBe(
      `“${WORDS}” Benjamin Franklin, Quilltip Library`
    )
  })

  it('a tip on the whole article shares the article, with no question', async () => {
    open({ ...receipt, line: null })
    expect(button().textContent).toContain('Share article')
    press()
    await settle()
    expect(shared).toEqual([{ url: plain() }])
    expect(created).toHaveLength(0)
    expect(toasts()).toEqual([])
  })
})

describe('a receipt that copies, and an answer that comes after the wait', () => {
  for (const [code, said, link] of [
    ['LINE_CHANGED', SHARE_LINE_CHANGED, plain],
    ['NOT_FOUND', SHARE_LINE_NO_LINK, () => null],
  ] as const) {
    let end: (worked: boolean) => void
    const waitOver = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500)
      })
      await settle()
    }
    /** A press whose address is the fallback with the words. */
    const pressed = async () => {
      native(false)
      copy = () => new Promise((resolve) => (end = resolve))
      open()
      press()
      await waitOver()
      expect(copied).toEqual([withWords()])
    }
    const answer = async () => {
      created[0]!.reject(refusal(code))
      await settle()
    }
    const ended = async (worked: boolean) => {
      end(worked)
      await settle()
    }

    it(`${code}: a copy refused after it shows no old link`, async () => {
      await pressed()
      expect(mayCopyOtherwise()).toBe(true)
      await answer()
      expect(mayCopyOtherwise()).toBe(false)
      await ended(false)
      expect(toasts().sort()).toEqual(
        [said, link()].filter((title) => title !== null).sort()
      )
    })

    it(`${code}: a copy that works after it is not confirmed`, async () => {
      await pressed()
      await answer()
      await ended(true)
      expect(toasts()).toEqual([said])
    })

    it(`${code}: the old link shown for a copy by hand goes`, async () => {
      await pressed()
      await ended(false)
      expect(toasts()).toEqual([withWords()])
      await answer()
      expect(toasts()).toEqual([said])
    })

    it(`${code}: it is said beside a copy confirmed before it`, async () => {
      await pressed()
      await ended(true)
      expect(toasts()).toEqual(['Link copied'])
      await answer()
      expect(toasts()).toEqual(['Link copied', said])
      expect(copied).toHaveLength(1)
    })

    it(`${code}: drawn again, it does not go back to the old words, until the line stands again`, async () => {
      await pressed()
      await ended(true)
      await answer()
      const again = async () => {
        act(() => root.render(null))
        for (const { id } of toastStore.get()) dismissToast(id)
        copied.length = 0
        copy = async () => true
        open()
        press()
        await waitOver()
      }
      await again()
      expect(created).toHaveLength(2)
      expect(copied).toEqual(link() ? [link()] : [])
      expect(toasts()).toContain(said)
      // The slow answer wins when it comes.
      created[1]!.resolve({ code: 'abcd2345' })
      await settle()
      expect(button().textContent).toContain('Share this line')
      press()
      await settle()
      expect(copied.at(-1)).toBe(`${location.origin}/p/abcd2345`)
      await again()
      expect(copied).toEqual([withWords()])
    })
  }
})
