// @vitest-environment happy-dom
import { act, createElement as element, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyText } from '@/system/clipboard'
import { Choice } from '@/system/components/Choice'
import { Choices } from '@/system/components/Choices'
import {
  COPY_BY_HAND_LABEL,
  COPY_LINK_TOAST,
  CopyLinkChoice,
  LINK_COPIED,
  LINK_COPIED_MS,
} from '@/system/components/CopyLinkChoice'
import { dismissToast, toastStore } from '@/system/toast'

// The choices sheet body: the order it draws, the cost read with its button,
// and the copy of a link with its toast or, when refused, a copy by hand.
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// Children as the third argument, which createElement's types refuse for a
// required `children` prop.
const createElement = element as unknown as (
  type: unknown,
  props: unknown,
  ...children: unknown[]
) => ReactElement

const ADDRESS = 'https://quilltip.test/a/sample#s-p-3'

let root: Root
let host: HTMLDivElement
let writeText: ReturnType<typeof vi.fn>
let execCommand: ReturnType<typeof vi.fn>

function setClipboard(api: 'works' | 'refuses' | 'absent') {
  writeText = vi.fn(() =>
    api === 'works'
      ? Promise.resolve()
      : Promise.reject(new DOMException('denied', 'NotAllowedError'))
  )
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: api === 'absent' ? undefined : { writeText },
  })
}

function setSelectionCopy(works: boolean) {
  execCommand = vi.fn(() => works)
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: execCommand,
  })
}

beforeEach(() => {
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value: true,
  })
  setClipboard('works')
  setSelectionCopy(false)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  for (const item of toastStore.get()) dismissToast(item.id)
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function press(button: HTMLElement) {
  await act(async () => {
    button.click()
    await Promise.resolve()
  })
}

function buttonNamed(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === name
  )
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

describe('copyText', () => {
  it('copies with the Clipboard API', async () => {
    expect(await copyText(ADDRESS)).toBe(true)
    expect(writeText).toHaveBeenCalledWith(ADDRESS)
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('copies by selection when the Clipboard API refuses', async () => {
    setClipboard('refuses')
    setSelectionCopy(true)
    expect(await copyText(ADDRESS)).toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
    // The helper's text area is gone again.
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('skips selection when the copy attempt has ended', async () => {
    setClipboard('refuses')
    setSelectionCopy(true)
    expect(await copyText(ADDRESS, () => false)).toBe(false)
    expect(writeText).toHaveBeenCalledWith(ADDRESS)
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('copies by selection outside a secure context', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false })
    setSelectionCopy(true)
    expect(await copyText(ADDRESS)).toBe(true)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('returns false when nothing copies, and gives focus back', async () => {
    setClipboard('absent')
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    expect(await copyText(ADDRESS)).toBe(false)
    expect(document.activeElement).toBe(opener)
  })
})

describe('Choices', () => {
  function draw(onDismiss = vi.fn(), onSelect = vi.fn()) {
    act(() =>
      root.render(
        createElement(
          Choices,
          {
            lead: createElement('h3', null, 'Tip this line $1'),
            note: 'This browser cannot tip from your balance.',
            onDismiss,
          },
          createElement(
            CopyLinkChoice,
            { primary: true, href: ADDRESS },
            'Copy link to this line'
          ),
          createElement(
            Choice,
            {
              cost: 'This spends $1 from your Stellar wallet.',
              onSelect,
            },
            'Tip $1 from your wallet'
          )
        )
      )
    )
    return { onDismiss, onSelect }
  }

  it('draws lead, note, the choices in order, then the way out', () => {
    draw()
    const order = [
      ...host.querySelectorAll(
        'h3, .qt-choices__note, button, .qt-choice__cost'
      ),
    ].map((node) => node.textContent)
    expect(order).toEqual([
      'Tip this line $1',
      'This browser cannot tip from your balance.',
      'Copy link to this line',
      'This spends $1 from your Stellar wallet.',
      'Tip $1 from your wallet',
      'Keep reading',
    ])
    expect(buttonNamed('Copy link to this line').dataset.variant).toBe(
      'primary'
    )
    expect(buttonNamed('Tip $1 from your wallet').dataset.variant).toBe(
      'secondary'
    )
    expect(buttonNamed('Keep reading').dataset.block).toBe('true')
  })

  it('reads the cost with its button and acts only on a press', async () => {
    const { onDismiss, onSelect } = draw()
    const wallet = buttonNamed('Tip $1 from your wallet')
    const cost = host.querySelector('.qt-choice__cost')
    expect(wallet.getAttribute('aria-describedby')).toBe(cost?.id)
    expect(onSelect).not.toHaveBeenCalled()
    await press(wallet)
    expect(onSelect).toHaveBeenCalledTimes(1)
    await press(buttonNamed('Keep reading'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(writeText).not.toHaveBeenCalled()
  })

  it('copies the link and says so in a toast', async () => {
    draw()
    await press(buttonNamed('Copy link to this line'))
    expect(writeText).toHaveBeenCalledWith(ADDRESS)
    expect(toastStore.get()).toMatchObject([
      { tone: 'done', ...COPY_LINK_TOAST },
    ])
    expect(host.querySelector('input')).toBeNull()
  })

  it('takes its own toast words', async () => {
    act(() =>
      root.render(
        createElement(
          CopyLinkChoice,
          {
            href: ADDRESS,
            toast: { description: 'It opens on this article.' },
          },
          'Copy link'
        )
      )
    )
    await press(buttonNamed('Copy link'))
    expect(toastStore.get()).toMatchObject([
      { title: 'Link copied', description: 'It opens on this article.' },
    ])
  })

  it('shows the link for a copy by hand when the copy is refused', async () => {
    setClipboard('refuses')
    const onCopied = vi.fn()
    act(() =>
      root.render(
        createElement(
          CopyLinkChoice,
          { href: ADDRESS, onCopied },
          'Copy link to this line'
        )
      )
    )
    await press(buttonNamed('Copy link to this line'))
    const field = host.querySelector('input')
    expect(field?.value).toBe(ADDRESS)
    expect(field?.readOnly).toBe(true)
    expect(document.activeElement).toBe(field)
    const label = host.querySelector(`label[for="${field?.id}"]`)
    expect(label?.textContent).toBe(COPY_BY_HAND_LABEL)
    expect(toastStore.get()).toEqual([])
    expect(onCopied).toHaveBeenCalledWith(false)
  })

  it('changes nothing after its sheet closes during the copy', async () => {
    let finish = () => {}
    writeText = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onCopied = vi.fn()
    act(() =>
      root.render(
        createElement(
          CopyLinkChoice,
          { href: ADDRESS, onCopied },
          'Copy link to this line'
        )
      )
    )
    const button = buttonNamed('Copy link to this line')
    await press(button)
    // A second press while the browser copies starts no second copy.
    await press(button)
    expect(writeText).toHaveBeenCalledTimes(1)
    act(() => root.render(null))
    await act(async () => {
      finish()
      await Promise.resolve()
    })
    expect(onCopied).toHaveBeenCalledWith(true)
    expect(toastStore.get()).toMatchObject([COPY_LINK_TOAST])
    expect(host.querySelector('input')).toBeNull()
    expect(errors).not.toHaveBeenCalled()
  })

  it('confirms in its own words for 2 s with confirm="label", no toast', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    act(() =>
      root.render(
        createElement(
          CopyLinkChoice,
          { href: ADDRESS, confirm: 'label' },
          'Copy link'
        )
      )
    )
    await press(buttonNamed('Copy link'))
    expect(host.querySelector('button')?.textContent).toBe(LINK_COPIED)
    expect(host.querySelector('[aria-live]')?.textContent).toBe(LINK_COPIED)
    expect(toastStore.get()).toEqual([])
    act(() => vi.advanceTimersByTime(LINK_COPIED_MS))
    expect(host.querySelector('button')?.textContent).toBe('Copy link')
    vi.useRealTimers()
  })

  it('with another address, or none, offers and confirms no earlier one', async () => {
    const OTHER = 'https://quilltip.test/a/sample'
    const field = () => host.querySelector('input')
    for (const [props, offered] of [
      [{ href: OTHER }, OTHER],
      [{ href: null, unavailable: 'No link.' }, null],
      // The same address drawn again changes nothing.
      [{ href: ADDRESS }, ADDRESS],
    ] as const) {
      const draw = (props: object) =>
        act(() =>
          root.render(
            createElement(
              CopyLinkChoice,
              { confirm: 'label', ...props },
              'Copy link'
            )
          )
        )
      // A copy that worked before it.
      setClipboard('works')
      draw({ href: ADDRESS })
      await press(buttonNamed('Copy link'))
      draw(props)
      const words = offered === ADDRESS ? LINK_COPIED : 'Copy link'
      expect(buttonNamed(words)).toBeTruthy()
      expect(host.querySelector('[aria-live]')!.textContent).toBe(
        offered === ADDRESS ? LINK_COPIED : ''
      )
      act(() => root.render(null))

      // A copy refused before it: the field keeps the reader, or gives the
      // focus to the button as it goes.
      setClipboard('refuses')
      draw({ href: ADDRESS })
      await press(buttonNamed('Copy link'))
      expect(document.activeElement).toBe(field())
      draw(props)
      expect(field()?.value ?? null).toBe(offered)
      expect(document.activeElement).toBe(
        offered ? field() : buttonNamed('Copy link')
      )
      if (offered) expect(field()!.selectionEnd).toBe(offered.length)
      act(() => root.render(null))

      // A copy refused after it: the other way to copy does not put the
      // earlier address on the clipboard.
      let refuse!: () => void
      writeText = vi.fn(
        () =>
          new Promise((_, reject) => (refuse = () => reject(new Error('no'))))
      )
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      })
      setSelectionCopy(true)
      draw({ href: ADDRESS })
      await press(buttonNamed('Copy link'))
      draw(props)
      await act(async () => {
        refuse()
        await Promise.resolve()
      })
      expect(execCommand).toHaveBeenCalledTimes(offered === ADDRESS ? 1 : 0)
      setSelectionCopy(false)
      act(() => root.render(null))
    }
    // With a toast as the confirmation, none comes for the earlier address.
    let finish = () => {}
    writeText = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const draw = (href: string) =>
      act(() =>
        root.render(createElement(CopyLinkChoice, { href }, 'Copy link'))
      )
    draw(ADDRESS)
    await press(buttonNamed('Copy link'))
    draw(OTHER)
    await act(async () => {
      finish()
      await Promise.resolve()
    })
    expect(toastStore.get()).toEqual([])
  })

  describe('a link that its maker withdraws', () => {
    const NEXT = 'https://quilltip.test/a/sample#s-p-4'
    const onCopied = vi.fn()
    const field = () => host.querySelector('input')
    /** Ends what the browser, or the maker of the link, was asked for. */
    let end!: { ok: (value?: unknown) => void; no: () => void }
    const waits = () =>
      vi.fn(
        () =>
          new Promise<never>(
            (ok, no) =>
              (end = { ok: ok as () => void, no: () => no(new Error('no')) })
          )
      )
    const slowClipboard = () =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (writeText = waits()) },
      })
    let make: () => Promise<string | null>
    const draw = (linkRevision: number, props: object = {}) =>
      act(() =>
        root.render(
          createElement(
            CopyLinkChoice,
            { href: null, make, linkRevision, onCopied, ...props },
            'Copy link'
          )
        )
      )
    const settle = (how: () => void) =>
      act(async () => {
        how()
        await new Promise((resolve) => setImmediate(resolve))
      })
    beforeEach(() => {
      onCopied.mockClear()
      make = async () => ADDRESS
    })

    it('leaves the open field, and gives the focus to the button', async () => {
      setClipboard('refuses')
      draw(0)
      await press(buttonNamed('Copy link'))
      await settle(() => {})
      expect(field()?.value).toBe(ADDRESS)
      expect(document.activeElement).toBe(field())
      draw(1)
      expect(field()).toBeNull()
      expect(document.activeElement).toBe(buttonNamed('Copy link'))

      // The next link is not in the field while the browser copies it.
      make = async () => NEXT
      slowClipboard()
      draw(1)
      await press(buttonNamed('Copy link'))
      await settle(() => {})
      expect(writeText).toHaveBeenCalledWith(NEXT)
      expect(field()).toBeNull()
      await settle(end.no)
      expect(field()?.value).toBe(NEXT)
    })

    it('is copied in no other way once the browser refuses', async () => {
      setSelectionCopy(true)
      for (const [revision, times] of [
        [0, 1],
        [1, 0],
      ] as const) {
        execCommand.mockClear()
        slowClipboard()
        draw(0)
        await press(buttonNamed('Copy link'))
        await settle(() => {})
        draw(revision)
        await settle(end.no)
        expect(execCommand).toHaveBeenCalledTimes(times)
        expect(onCopied).toHaveBeenCalledTimes(1)
        expect(field()).toBeNull()
        act(() => root.render(null))
      }
      expect(toastStore.get()).toHaveLength(1)
    })

    it('is not offered by hand once the browser refuses', async () => {
      slowClipboard()
      draw(0)
      await press(buttonNamed('Copy link'))
      await settle(() => {})
      // The same address drawn again changes nothing of that.
      draw(1, { href: ADDRESS })
      await settle(end.no)
      expect(field()).toBeNull()
      expect(onCopied).not.toHaveBeenCalled()
    })

    it('is not confirmed, in a toast or on the button', async () => {
      slowClipboard()
      draw(0)
      await press(buttonNamed('Copy link'))
      await settle(() => {})
      draw(1)
      await settle(end.ok)
      expect(toastStore.get()).toEqual([])
      expect(onCopied).not.toHaveBeenCalled()

      setClipboard('works')
      draw(1, { confirm: 'label' })
      await press(buttonNamed('Copy link'))
      await settle(() => {})
      expect(host.querySelector('button')?.textContent).toBe(LINK_COPIED)
      draw(2, { confirm: 'label' })
      expect(host.querySelector('button')?.textContent).toBe('Copy link')
    })

    it('is not copied when it comes only after that', async () => {
      make = waits()
      draw(0)
      await press(buttonNamed('Copy link'))
      draw(1)
      await settle(() => end.ok(ADDRESS))
      expect(writeText).not.toHaveBeenCalled()
      expect(field()).toBeNull()
      // The button takes the next press.
      make = async () => NEXT
      draw(1)
      await press(buttonNamed('Copy link'))
      await settle(() => {})
      expect(writeText).toHaveBeenCalledWith(NEXT)
    })
  })

  it('ignores presses while its address is being made', async () => {
    act(() =>
      root.render(createElement(CopyLinkChoice, { href: null }, 'Copy link'))
    )
    const button = buttonNamed('Copy link')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await press(button)
    expect(writeText).not.toHaveBeenCalled()
  })
})
