/**
 * A page with the app's own sheets on it, whose sign-in and whose server's
 * answers a test moves. For what an open sheet keeps while the page asks again
 * whether the sign-in still stands (shell/sheets/useKeptAnswer.ts).
 */
import {
  act,
  createElement as h,
  Fragment,
  useLayoutEffect,
  type ReactElement,
} from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { vi } from 'vitest'
import {
  AuthSessionContext,
  PrivateView,
  VisiblePair,
  type Visibility,
} from '@/lib/auth/privateView'
import { SheetLayer } from '@/shell/SheetLayer'
import { sheetStack } from '@/shell/sheetStack'
import { useSheets } from '@/shell/useSheets'
import { resetPresses } from '@/system/pressGuard'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

export type Stand = {
  view: Visibility
  pair: string | null
  confirming?: boolean
}
export const HERE: Stand = { view: 'current', pair: 'reader-a|1' }
export const CHECKED: Stand = { view: 'checking', pair: 'reader-a|1' }
/** The same account, signed in anew. */
export const NEW_SESSION: Stand = { view: 'current', pair: 'reader-a|2' }
export const ANOTHER: Stand = { view: 'current', pair: 'reader-b|1' }
export const OUT: Stand = { view: 'signed-out', pair: null }

let root: Root
let around: (page: ReactElement) => ReactElement
/** What the reader could see, after each commit of the page and after every
 * change a test makes: the browser would draw no more than these. */
export let frames: string[] = []

/** The whole document, attributes and typed words included. */
export const document_ = () =>
  document.documentElement.outerHTML +
  [...document.querySelectorAll('input')].map((field) => field.value).join()

function Page() {
  const entries = useSheets()
  useLayoutEffect(() => {
    // After the sheets' own effects, which can still change this commit.
    queueMicrotask(() => frames.push(document_()))
  })
  return h(
    Fragment,
    null,
    h('button', { type: 'button', id: 'under' }, 'Tip'),
    h(SheetLayer, { entries, wide: false })
  )
}

const draw = (next: Stand) =>
  root.render(
    h(
      AuthSessionContext.Provider,
      {
        value: {
          signOutFrom: null,
          awaitingConfirmation: next.confirming ?? false,
          beginSignOut: () => {},
          failSignOut: () => {},
        },
      },
      h(
        VisiblePair.Provider,
        { value: next.pair },
        h(PrivateView.Provider, { value: next.view }, around(h(Page)))
      )
    )
  )

export function openPage(wrap: typeof around = (page) => page) {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'],
  })
  // A frame every 16 ms of the test's own clock.
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) =>
    setTimeout(() => frame(performance.now()), 16)
  )
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  vi.advanceTimersByTime(10_000)
  resetPresses()
  frames = []
  around = wrap
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
}

export async function closePage() {
  await act(async () => sheetStack.closeAll())
  await wait(1_000)
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.replaceChildren()
}

export const become = (next: Stand) => act(async () => draw(next))
/** One commit, and nothing after it: what the browser would draw. */
export const inOneCommit = (next: Stand) => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  env.IS_REACT_ACT_ENVIRONMENT = false
  flushSync(() => draw(next))
  env.IS_REACT_ACT_ENVIRONMENT = true
  frames.push(document_())
}
export const open = (id: string, props: unknown = {}) =>
  act(async () => void sheetStack.open(id, props))
export const wait = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

export const dialog = () => document.querySelector('dialog')
export const covered = () =>
  document.querySelector('[data-sheet-checked]') !== null
export const button = (name: string | RegExp) =>
  [...document.querySelectorAll('button')].find((el) => {
    const said = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim()
    return typeof name === 'string' ? said === name : name.test(said)
  })
export const field = (label: string) =>
  [...document.querySelectorAll('label')]
    .filter((el) => el.textContent?.trim() === label)
    .map((el) => document.getElementById(el.htmlFor) as HTMLInputElement)[0]
export const type = (into: HTMLInputElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!.set!.call(into, text)
    into.dispatchEvent(new Event('input', { bubbles: true }))
  })

const pointer = (kind: string, on: Element) =>
  on.dispatchEvent(
    new PointerEvent(kind, {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch',
    })
  )
const press = (kind: string, on: Element) =>
  on.dispatchEvent(
    new KeyboardEvent(kind, { bubbles: true, cancelable: true, key: 'Enter' })
  )
const click = (on: Element, detail: number) =>
  on.dispatchEvent(
    new MouseEvent('click', { bubbles: true, cancelable: true, detail })
  )
/** The three ways to press a button: a finger, a key, a screen reader. */
export const PRESSES = {
  finger: (on: Element) =>
    act(async () => {
      pointer('pointerdown', on)
      pointer('pointerup', on)
      click(on, 1)
    }),
  key: (on: Element) =>
    act(async () => {
      press('keydown', on)
      click(on, 0)
      press('keyup', on)
    }),
  'screen reader': (on: Element) => act(async () => void click(on, 0)),
}

type Asked = { name: string; args: Record<string, unknown> }

/**
 * The server's answers, as Convex's own client gives them to `useQuery` and
 * `usePaginatedQuery`: a question is asked when its first reader comes, is
 * answered `after` some time, and is forgotten with its last reader. So a read
 * that was let go has no answer again until the server gives one.
 */
export function liveReads(answer: (asked: Asked) => unknown) {
  const reads = new Map<
    string,
    { told: Set<() => void>; answer?: { value: unknown } }
  >()
  const client = {
    /** How long the answer to a question takes; null: it never comes. */
    after: (_name: string): number | null => 0,
    asked: [] as Asked[],
    logger: { log() {}, warn() {}, error() {}, logVerbose() {} },
    watchQuery(query: FunctionReference<'query'>, args: Asked['args'] = {}) {
      const name = getFunctionName(query)
      const key = `${name} ${JSON.stringify(args)}`
      return {
        journal: () => undefined,
        localQueryResult: () => reads.get(key)?.answer?.value,
        onUpdate(told: () => void) {
          let read = reads.get(key)
          if (!read) {
            const fresh = { told: new Set<() => void>() }
            reads.set(key, (read = fresh))
            client.asked.push({ name, args })
            const after = client.after(name)
            if (after !== null)
              setTimeout(() => {
                if (reads.get(key) !== fresh) return
                Object.assign(fresh, {
                  answer: { value: answer({ name, args }) },
                })
                fresh.told.forEach((tell) => tell())
              }, after)
          }
          read.told.add(told)
          return () => {
            read.told.delete(told)
            if (!read.told.size && reads.get(key) === read) reads.delete(key)
          }
        },
      }
    },
  }
  return client
}
