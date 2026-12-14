// @vitest-environment happy-dom
// A writer's thanks for a tip: what is asked, what is known while answers
// come and go, the reader's words, and the words for a refusal.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThanksNews } from '@/components/payments/ThanksNews'
import { ThankedYou } from '@/components/payments/ThankedYou'
import { thanksNotSent } from '@/components/pocket/copy'
import { useSayThanks, useThanks } from '@/hooks/payments/useThanks'
import {
  lastThanks,
  rememberThanks,
  thankedBy,
  THANKS_READ_LIMIT,
  thanksQuestions,
  thanksViewOf,
  type ThanksView,
} from '@/lib/payments/thanks'
import { paymentsStore } from '@/lib/payments/store'
import { THANKS_READ_LIMIT as SERVER_LIMIT } from '@/convex/thanks'

type Questions = Record<
  string,
  { query: never; args: { receiptIds: string[] } }
>
let answer: (receiptIds: string[]) => unknown = () => undefined
const asked: string[][] = []
const mutate = vi.fn()
vi.mock('convex/react', () => ({
  useQueries: (questions: Questions) =>
    Object.fromEntries(
      Object.entries(questions).map(([key, { query, args }]) => {
        expect(getFunctionName(query)).toBe('thanks:forReceipts')
        asked.push(args.receiptIds)
        return [key, answer(args.receiptIds)]
      })
    ),
  useMutation: (ref: never) => {
    expect(getFunctionName(ref)).toBe('thanks:say')
    return mutate
  },
}))

/** As the server answers: the writer's name goes to the reader only. */
const yes = (receiptId: string, writerName: string | null = null) => ({
  receiptId,
  role: writerName === null ? ('writer' as const) : ('reader' as const),
  thanked: true,
  writerName,
})
const none = lastThanks('nobody')
/** What an account knows after these answers about receipt `a`. */
let accounts = 0
const after = (...answers: ReturnType<typeof yes>[][]) => {
  const account = `known-${++accounts}`
  for (const answer of answers)
    rememberThanks(
      account,
      thanksViewOf([['a']], [answer], lastThanks(account))
    )
  return lastThanks(account)
}

describe('what is asked', () => {
  it('asks in groups no larger than the server takes', () => {
    expect(THANKS_READ_LIMIT).toBe(SERVER_LIMIT)
    const ids = Array.from({ length: 101 }, (_, i) => `r${i}`)
    const questions = thanksQuestions(ids)
    expect(questions.map((q) => q.length)).toEqual([50, 50, 1])
    expect(questions.flat()).toEqual(ids)
    expect(thanksQuestions([])).toEqual([])
  })
})

describe('what is known', () => {
  it('an answer says which receipts were thanked; one left out is not known', () => {
    const view = thanksViewOf([['a', 'b']], [[yes('a', 'Tomás Reyes')]], none)
    expect(view.of('a')).toEqual({ thanked: true, writerName: 'Tomás Reyes' })
    expect(view.of('b')).toBeNull()
    expect(view.settled).toBe(true)
  })
  it('a view that waits shows what was last known', () => {
    const last = after([yes('a')])
    const waiting = thanksViewOf([['a', 'b']], [undefined], last)
    expect(waiting.of('a')?.thanked).toBe(true)
    expect(waiting.of('b')).toBeNull()
    expect(waiting.settled).toBe(false)
  })
  it('its own answer leaves a receipt out: absent, whatever was last known', () => {
    const last = after([yes('a')])
    expect(thanksViewOf([['a']], [[]], last).of('a')).toBeNull()
    expect(
      thanksViewOf([['a']], [[{ ...yes('a'), thanked: false }]], last).of('a')
        ?.thanked
    ).toBe(false)
  })
  it('its own answer has the thanks: present, whatever was last known', () => {
    for (const last of [none, after([])])
      expect(thanksViewOf([['a']], [[yes('a')]], last).of('a')?.thanked).toBe(
        true
      )
  })
  it('a failed question shows what was last known, and is not waited for', () => {
    const failed = (last: ReturnType<typeof after>) =>
      thanksViewOf([['a']], [new Error('no')], last)
    expect(failed(after([yes('a')])).of('a')?.thanked).toBe(true)
    expect(failed(after([yes('a')])).settled).toBe(true)
    expect(failed(none).of('a')).toBeNull()
    expect(failed(none).settled).toBe(true)
  })
  it('a view that waits writes nothing', () => {
    const account = 'two-views'
    const view = (answer: unknown[] | undefined) =>
      thanksViewOf([['a']], [answer as never], lastThanks(account))
    rememberThanks(account, view([yes('a')]))
    // Both drawn while `a` was thanked; the one that waits commits last.
    const answered = view([])
    const waiting = view(undefined)
    expect(waiting.of('a')?.thanked).toBe(true)
    rememberThanks(account, answered)
    rememberThanks(account, waiting)
    expect(lastThanks(account).get('a')).toBeNull()
  })
  it('a receipt the server left out is answered: nothing waits for it', () => {
    const view = thanksViewOf([['a']], [undefined], after([]))
    expect(view.of('a')).toBeNull()
    expect(view.settled).toBe(true)
  })
  it('nothing asked is nothing to wait for', () => {
    expect(thanksViewOf([], [], none).settled).toBe(true)
  })
})

describe('the live read', () => {
  let root: Root
  let view: ThanksView
  let say: ReturnType<typeof useSayThanks>
  function Probe({ ids }: { ids: string[] }) {
    view = useThanks(ids)
    say = useSayThanks()
    return null
  }
  const render = (ids: string[]) =>
    act(async () => root.render(createElement(Probe, { ids })))
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    asked.length = 0
    mutate.mockReset()
    paymentsStore.set({ auth: 'signed-in', session: 'reader1|s1' })
    root = createRoot(document.createElement('div'))
  })
  afterEach(() => act(() => root.unmount()))

  it('a longer list keeps its words while its question is answered', async () => {
    answer = (ids) => ids.map((id) => yes(id))
    await render(['live-1'])
    expect(view.of('live-1')?.thanked).toBe(true)
    answer = () => undefined
    await render(['live-1', 'live-2'])
    expect(asked.at(-1)).toEqual(['live-1', 'live-2'])
    expect(view.of('live-1')?.thanked).toBe(true)
    expect(view.of('live-2')).toBeNull()
  })

  it('a thanks the server leaves out does not come back while a new question is out', async () => {
    answer = (ids) => ids.map((id) => yes(id))
    await render(['gone-1', 'stays-1'])
    expect(view.of('gone-1')?.thanked).toBe(true)
    answer = () => [yes('stays-1')]
    await render(['stays-1', 'gone-1'])
    expect(view.of('gone-1')).toBeNull()
    answer = () => undefined
    await render(['gone-1', 'stays-1'])
    expect(view.of('gone-1')).toBeNull()
    expect(view.of('stays-1')?.thanked).toBe(true)
  })

  it('what one account knew is nothing to another', async () => {
    answer = (ids) => ids.map((id) => yes(id))
    await render(['mine-1'])
    expect(view.of('mine-1')?.thanked).toBe(true)
    answer = () => undefined
    const signedInAs = (user: string | null) =>
      act(async () =>
        paymentsStore.set(
          user
            ? { auth: 'signed-in', session: `${user}|s1` }
            : { auth: 'signed-out', session: null }
        )
      )
    await signedInAs('reader2')
    expect(view.of('mine-1')).toBeNull()
    expect(view.settled).toBe(false)
    asked.length = 0
    await signedInAs(null)
    expect(view.of('mine-1')).toBeNull()
    expect(view.settled).toBe(true)
    expect(asked).toEqual([])
    await signedInAs('reader1')
    expect(view.of('mine-1')?.thanked).toBe(true)
  })

  it('a read that fails after its answer keeps the thanks, and the next answer is no news', async () => {
    const told: (string | null)[] = []
    function Row() {
      const thanks = useThanks(['news-1'])
      const by = thankedBy(thanks, 'news-1')
      told.push(by)
      return createElement(ThanksNews, {
        tips: [{ id: 'news-1', by, writer: 'tomas' }],
        settled: thanks.settled,
      })
    }
    const host = document.createElement('div')
    const row = createRoot(host)
    const given = async (next: unknown) => {
      answer = () => next
      await act(async () => row.render(createElement(Row)))
      return told.at(-1)
    }
    const said = () => host.querySelector('[role="status"]')!.firstElementChild
    const thanked = () => [yes('news-1', 'Tomás Reyes')]
    expect(await given([{ ...yes('news-1'), thanked: false }])).toBeNull()
    expect(said()).toBeNull()
    expect(await given(thanked())).toBe('Tomás')
    const once = said()
    expect(once!.textContent).toBe('Tomás thanked you.')
    // Twice: a failure is not kept as an answer either.
    for (const error of [new Error('no'), new Error('still no')])
      expect(await given(error)).toBe('Tomás')
    expect(await given(thanked())).toBe('Tomás')
    // New words are a new element: this is the one said before.
    expect(said()).toBe(once)
    act(() => row.unmount())
  })

  it('a read that fails is not known and never throws', async () => {
    answer = () => new Error('[CONVEX] Server Error')
    await render(['failed-1'])
    expect(view.of('failed-1')).toBeNull()
    expect(view.settled).toBe(true)
  })

  it('asks nothing for no tips, and says thanks by receipt id', async () => {
    await render([])
    expect(asked).toEqual([])
    mutate.mockResolvedValue({ thankedAt: 1 })
    await say('receipt-1')
    expect(mutate).toHaveBeenCalledWith({ receiptId: 'receipt-1' })
  })
})

describe('the reader’s words', () => {
  const words = (writerName: string | null) => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(
      createElement(ThankedYou, { writerName })
    )
    return host.textContent
  }
  it('uses the writer’s first name, by the rule every tip uses', () => {
    expect(words('Tomás Reyes')).toBe('Tomás thanked you')
    expect(words('Wolfgangalexandrovic Reyes')).toBe(
      'Wolfgangalexandrovic thanked you'
    )
    expect(words('Wolfgangalexandrovichius Reyes')).toBe(
      'The writer thanked you'
    )
    expect(words('tomas@example.com')).toBe('The writer thanked you')
    expect(words(null)).toBe('The writer thanked you')
  })
  it('isolates a stored name from the words around it', () => {
    expect(
      renderToStaticMarkup(
        createElement(ThankedYou, { writerName: '‮Jun Park' })
      )
    ).toContain('<bdi>‮Jun</bdi> thanked you')
  })
})

describe('a refusal', () => {
  const refused = (code: string) => thanksNotSent({ data: { code } })
  it('says what is so when no retry can change it, else to try again', () => {
    expect(refused('THANKS_NOT_COUNTED')).toMatch(/did not go through/)
    expect(refused('THANKS_NOT_CURRENT')).toMatch(/earlier test period/)
    expect(refused('THANKS_NOT_ALLOWED')).toMatch(/Only the writer/)
    expect(refused('NOT_SIGNED_IN')).toMatch(/Sign in/)
    const again = 'Your thanks did not go. Try again.'
    for (const error of [new Error('offline'), null, 'text', { data: 'x' }])
      expect(thanksNotSent(error)).toBe(again)
    expect(refused('SOMETHING_NEW')).toBe(again)
  })
})
