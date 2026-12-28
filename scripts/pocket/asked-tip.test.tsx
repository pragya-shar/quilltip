// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAskedTip } from '@/components/pocket/askedTip'
import { fakePayments } from '@/lib/payments/fake'
import { paymentsStore } from '@/lib/payments/store'
import {
  PocketSourceContext,
  unwiredSource,
  type PocketSource,
} from '@/lib/pocket/source'
import type { ActivityItem, ActivityView } from '@/lib/pocket/types'
import { YOUR_TIPS } from '@/shell/pocket/tipsToYou'
import { sheetStack } from '@/shell/sheetStack'

// The tip the balance was opened for: from the list, or asked for once by its
// id when the list does not hold it, and never for anything else.

vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const views = fakePayments('ready')
const tip = (id: string): ActivityItem => ({
  ...views.readerActivity.items[0]!,
  id,
})
const list = (
  ids: string[],
  status: ActivityView['status'] = 'ready'
): ActivityView => ({ ...views.readerActivity, status, items: ids.map(tip) })

let root: Root
let asks: string[]
let answers: ((tip: ActivityItem | null) => void)[]
let refuse: ((error: Error) => void)[]
const seen: (string | null)[] = []
const ask = (id: string) => {
  asks.push(id)
  return new Promise<ActivityItem | null>((resolve, reject) => {
    answers.push(resolve)
    refuse.push(reject)
  })
}
const live: PocketSource = { ...unwiredSource, useAskTip: () => ask }

function Balance({ sent }: { sent: ActivityView }) {
  const found = useAskedTip(sent)
  seen.push(found && found.id)
  return null
}
const draw = (sent: ActivityView, source = live) =>
  act(async () =>
    root.render(
      <PocketSourceContext.Provider value={source}>
        <Balance sent={sent} />
      </PocketSourceContext.Provider>
    )
  )
const open = (tip?: string) =>
  act(
    () =>
      void sheetStack.open('pocket', { at: YOUR_TIPS, since: Date.now(), tip })
  )
const now = () => seen.at(-1)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  asks = []
  answers = []
  refuse = []
  seen.length = 0
  paymentsStore.set({ auth: 'signed-in', session: 'reader1|s1' })
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  act(() => sheetStack.closeAll())
  vi.unstubAllGlobals()
})

it('is the list’s own when the list holds it, and nothing is asked', async () => {
  open('b')
  await draw(list(['a', 'b']))
  expect(now()).toBe('b')
  expect(asks).toEqual([])
})

it('is asked for once by its id when the list does not hold it', async () => {
  open('old')
  await draw(list([], 'loading'))
  expect(asks).toEqual([])
  await draw(list(['a', 'b']))
  expect(now()).toBeNull()
  await draw(list(['new', 'a', 'b']))
  expect(asks).toEqual(['old'])
  await act(async () => answers[0]!(tip('old')))
  expect(now()).toBe('old')
  await draw(list(['newer', 'new', 'a', 'b']))
  expect(asks).toEqual(['old'])
})

it.each([
  ['the server gives none', () => answers[0]!(null)],
  ['the read fails', () => refuse[0]!(new Error('no answer'))],
])('is none when %s', async (_, end) => {
  open('old')
  await draw(list(['a']))
  await act(async () => end())
  expect(now()).toBeNull()
  expect(asks).toEqual(['old'])
})

it('is none, and nothing is asked, when nobody asked for a tip, or the source cannot', async () => {
  await draw(list(['a']))
  expect(now()).toBeNull()
  open()
  await draw(list(['a']))
  expect(now()).toBeNull()
  expect(asks).toEqual([])
  open('old')
  await draw(list(['a']), unwiredSource)
  expect(now()).toBeNull()
})

it('is never an answer for the press before', async () => {
  open('old')
  await draw(list(['a']))
  await act(async () => answers[0]!(tip('old')))
  expect(now()).toBe('old')
  open('older')
  await draw(list(['a']))
  expect(now()).toBeNull()
  await act(async () => answers[1]!(tip('older')))
  expect(now()).toBe('older')
  expect(asks).toEqual(['old', 'older'])
})

it('is never an answer for the account before', async () => {
  open('old')
  await draw(list(['a']))
  await act(async () => answers[0]!(tip('old')))
  expect(now()).toBe('old')
  await act(async () => paymentsStore.set({ session: 'reader2|s1' }))
  expect(now()).toBeNull()
  expect(asks).toEqual(['old', 'old'])
  // The first one's answer again, late, changes nothing.
  await act(async () => answers[0]!(tip('old')))
  expect(now()).toBeNull()
  await act(async () => answers[1]!(null))
  expect(now()).toBeNull()
})
