// @vitest-environment happy-dom
/**
 * A tip, or a line to keep, pressed signed out on a long passage. As many
 * characters as the page lets a reader choose, and the server takes, go
 * through sign-in; and the bar says that there was no price only when its
 * button stated none. With an account, one character more sends nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChosenLine } from '@/components/read/LineEngine'
import { choosePassage, textNodes } from '@/hooks/read/passageOffsets'
import { selectedPassage } from '@/hooks/read/selectedPassage'
import {
  INTENT_KEY,
  INTENT_TTL_MS,
  markIntentSignedIn,
  takeIntent,
} from '@/lib/auth/intent'
import { tipPassage } from '@/convex/lib/chain/tabLedger'
import { createOutbox } from '@/lib/payments/outbox'
import { createSendQueue } from '@/lib/payments/send-queue'
import { sendBalanceTip } from '@/lib/payments/tip'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL = 'https://long-passage.invalid'
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
const page = vi.hoisted(() => ({
  /** What sign-in was opened with, in order. */
  signIns: [] as unknown[],
  /** What the first tip's sheet was opened with, in order. */
  sheets: [] as unknown[],
}))
// No sheet is registered: the press goes to the sign-in page, and what it
// was for is kept in this tab.
vi.mock('@/shell/signIn', () => ({
  openSignIn: (intent: unknown) => (page.signIns.push(intent), false),
}))
vi.mock('@/shell/firstTipBar', async (original) => ({
  ...((await original()) as object),
  armFirstTip: async () => null,
  openFirstTip: (intent: unknown) =>
    !!intent && (page.sheets.push(intent), true),
}))
vi.mock('@/components/read/FirstTipHandoff', () => ({ default: () => null }))
vi.mock('@/components/read/FirstTipView', () => ({ default: () => null }))

const { PRESS_SENT_NOTHING, refusalWords } =
  await import('@/components/read/refusalWords')
const { NO_PRICE_YET } = await import('@/components/read/noPriceWords')
const { answerPress } = await import('@/components/read/signInPress')
const { pressReady } = await import('@/components/read/firstTipParts')

const PATH = '/tomas/ledger'
const PRICE = { cents: 100, display: '$1.00', short: '$1' }
const TERMS = { minTipCents: 4, perTipCents: 500, quickTipMaxCents: 500 }
/** One sentence of so many characters. */
const sentence = (length: number) =>
  `${'She counted it twice and wrote it down, '.repeat(200).slice(0, length - 2)}s.`

/** An article of one paragraph. */
function article(words: string) {
  document.body.innerHTML = '<div id="read-body"><p></p></div>'
  const root = document.getElementById('read-body')!
  root.querySelector('p')!.textContent = words
  return { root, node: textNodes(root)[0]! }
}
/** The whole paragraph, chosen by the browser's own selection. */
function selected(words: string) {
  const { root, node } = article(words)
  const range = document.createRange()
  range.selectNodeContents(node)
  return selectedPassage(root, range)
}
/** The sentence under one tap. */
function tapped(words: string) {
  const { root, node } = article(words)
  return choosePassage(root, { node, offset: 3 })
}

const release = vi.fn()
const next = vi.fn()
const asking = (
  kind: 'tip' | 'keep',
  passage: unknown,
  ceiling: typeof PRICE | null = PRICE
) =>
  ({
    kind,
    article: {
      id: 'a1',
      href: PATH,
      title: 'The ledger',
      writer: { name: 'Tomás Reyes', payTo: 'GWRITERPAYEE' },
    },
    passage,
    ceiling,
    short: (amount: typeof PRICE) => ({ ...amount, display: '$1' }),
    away: false,
    next,
    unasked: false,
  }) as unknown as Parameters<typeof answerPress>[0]

let terms: unknown = TERMS
beforeEach(() => {
  page.signIns = []
  page.sheets = []
  terms = TERMS
  release.mockClear()
  next.mockClear()
  sessionStorage.clear()
  localStorage.clear()
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify({ status: 'success', value: terms }))
  )
})

/** Every way to a passage of more than 600 characters, and the longest one in
 * the characters that take the most room in the tab's storage. */
const LONG: [string, () => unknown, number][] = [
  ['a selection of 601', () => selected(sentence(601)), 601],
  ['one tap on a sentence of 1,489', () => tapped(sentence(1_489)), 1_489],
  ['the longest selection', () => selected(sentence(5_000)), 5_000],
  ['the longest, all quote marks', () => selected('"'.repeat(5_000)), 5_000],
  ['the longest, all backslashes', () => selected('\\'.repeat(5_000)), 5_000],
  [
    'the longest, almost all line breaks',
    () => selected(`a${'\n'.repeat(4_998)}a`),
    5_000,
  ],
  [
    'the longest, all control characters',
    () => selected('\u0001'.repeat(5_000)),
    5_000,
  ],
]

describe.each(['tip', 'keep'] as const)('a %s on a long passage', (kind) => {
  it.each(LONG)(
    '%s comes back whole after sign-in',
    (_name, choose, length) => {
      const passage = choose() as ChosenLine
      expect(passage.text).toHaveLength(length)
      answerPress(asking(kind, passage), null, passage, release, false)
      expect(next).toHaveBeenCalledTimes(1)
      markIntentSignedIn('u1')
      const back = takeIntent(kind, PATH, 'u1')
      expect(back).toMatchObject({
        kind,
        passage: { text: passage.text, startOffset: 0, endOffset: length },
        ...(kind === 'tip' && { amount: PRICE }),
      })
    }
  )

  it('a passage of 5,001, which no tip and no kept line takes, goes to sign-in without it', () => {
    const passage = tapped(sentence(5_001)) as ChosenLine
    expect(passage.text).toHaveLength(5_001)
    answerPress(asking(kind, passage), null, passage, release, false)
    expect(next).toHaveBeenCalledTimes(1)
    expect(page.signIns[0] ?? null).toBeNull()
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
  })
})

describe('the bar of a reader with no account', () => {
  const bar = () => {
    const open = vi.fn((..._given: unknown[]) => true)
    const say = vi.fn()
    return { open, say, newcomer: { open, say } as never }
  }

  it.each(LONG)('%s opens the first tip for these words', (_name, choose) => {
    const { open, say, newcomer } = bar()
    const passage = choose() as ChosenLine
    answerPress(asking('tip', passage), newcomer, passage, release, false)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0]![0]).toMatchObject({
      kind: 'tip',
      articleId: 'a1',
      amount: PRICE,
      passage: { text: passage.text },
    })
    expect(say).not.toHaveBeenCalled()
  })

  it('a button that stated no price: the press waits for it, and only its end says that there was none', () => {
    const { open, say, newcomer } = bar()
    const passage = selected(sentence(1_489)) as ChosenLine
    answerPress(asking('tip', passage, null), newcomer, passage, release, false)
    expect(open).toHaveBeenCalledTimes(1)
    const [intent, , , missed] = open.mock.calls[0]!
    expect(intent).toBeNull()
    expect(say).not.toHaveBeenCalled()
    ;(missed as () => void)()
    expect(say.mock.calls).toEqual([[{ line: passage, words: NO_PRICE_YET }]])
  })

  it('a button that stated its price never says that there was none: sign-in answers what cannot be tipped', () => {
    const { open, say, newcomer } = bar()
    const passage = tapped(sentence(5_001)) as ChosenLine
    answerPress(asking('tip', passage), newcomer, passage, release, false)
    expect(open).not.toHaveBeenCalled()
    expect(say).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledTimes(1)
  })
})

// A tap chooses a whole sentence, however long; a selection by hand ends at
// the limit.
describe('a reader with an account, on a sentence of', () => {
  /** What the server's own check of the line says to these words. */
  async function refusedFor(text: string) {
    const content = [{ type: 'paragraph', content: [{ type: 'text', text }] }]
    try {
      await tipPassage(
        { slug: 'ledger', content: { type: 'doc', content } } as never,
        { text, startOffset: 0, endOffset: text.length }
      )
      return null
    } catch (error) {
      return error as Error
    }
  }
  /** One press through the real queue, whose prepare is refused so. */
  async function pressed(refusal: Error) {
    const ends: { status: string; code?: string }[] = []
    const binding = { userId: 'u1', readerAddress: 'GREADER' }
    const signer = {
      scope: binding,
      send: (...[entry, keyId, deps]: Parameters<typeof sendBalanceTip>) =>
        sendBalanceTip(entry, keyId, { ...deps, sign, commit: async () => {} }),
    }
    const sign = vi.fn()
    const submitTip = vi.fn()
    const outbox = createOutbox()
    const queue = createSendQueue(binding, {
      context: () => ({ binding, signer, keyId: 1 }) as never,
      outbox,
      convex: { prepareTip: () => Promise.reject(refusal), submitTip } as never,
      newRequestId: () => 'another',
      report: (_id, job) => void ends.push(job),
      lock: async (_name, run) => ({ ran: true, value: await run() }),
      locksSupported: () => true,
    })
    const entry = {
      requestId: 'req-1',
      userId: 'u1',
      articleId: 'a1',
      passage: null,
      amountCents: 100,
      estimate: '0',
      priceUsd: 0.1,
      priceToken: 'CTOKEN',
      payTo: 'GWRITERPAYEE',
      createdAt: Date.now(),
      meta: { articleTitle: 'The ledger', writerName: 'Tomás', href: PATH },
    }
    outbox.put(entry)
    queue.enqueue(entry)
    await queue.idle()
    expect(sign).not.toHaveBeenCalled()
    expect(submitTip).not.toHaveBeenCalled()
    expect(outbox.list('u1')).toEqual([])
    expect(ends).toMatchObject([{ status: 'failed' }])
    return refusalWords(ends[0]!.code!, {
      amount: '$1',
      writer: 'Tomás',
      canAdd: false,
      canSetUp: false,
    })
  }

  it('5,000: the server takes the line', async () => {
    const { text } = tapped(sentence(5_000)) as ChosenLine
    expect(await refusedFor(text)).toBeNull()
  })

  it('5,001: nothing is signed or sent, and the bar says that, and no word of a price', async () => {
    const { text } = tapped(sentence(5_001)) as ChosenLine
    const refusal = await refusedFor(text)
    expect(refusal).toMatchObject({ data: { code: 'INVALID_PREPARE' } })
    expect(await pressed(refusal!)).toEqual({
      words: PRESS_SENT_NOTHING,
      leave: 'Keep reading',
    })
  })

  it('control: a refusal with words of its own keeps them on the same way', async () => {
    const limit = Object.assign(new Error('limit'), {
      data: { code: 'TAB_DAILY_LIMIT', message: null },
    })
    expect((await pressed(limit)).words).toMatch(/^You have reached today’s/)
  })
})

describe('a press that is ready on the bar', () => {
  function press(passage: unknown, ceiling: typeof PRICE | null) {
    const said: unknown[] = []
    const taken = pressReady(
      { current: null } as never,
      asking('tip', passage, ceiling),
      passage as ChosenLine,
      () => release,
      (now) => void said.push(now)
    )
    return { taken, said }
  }

  it('with its price stated, on words that cannot be tipped: it is not taken, and nothing is said', () => {
    const { taken, said } = press(tapped(sentence(5_001)), PRICE)
    expect(taken).toBe(false)
    expect(said).toEqual([])
    expect(release).not.toHaveBeenCalled()
  })

  it('no price stated, and it comes: the sheet has the whole passage at that price', async () => {
    const passage = tapped(sentence(1_489)) as ChosenLine
    const { taken, said } = press(passage, null)
    expect(taken).toBe(true)
    await vi.waitFor(() => expect(page.sheets).toHaveLength(1))
    expect(page.sheets[0]).toMatchObject({
      amount: { cents: 100 },
      passage: { text: passage.text },
    })
    expect(said.at(-1)).toBe(false)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('no price stated, and it comes, on words that cannot be tipped: sign-in, and no word of a price', async () => {
    const { said } = press(tapped(sentence(5_001)), null)
    await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1))
    expect(page.sheets).toEqual([])
    expect(page.signIns[0] ?? null).toBeNull()
    expect(said.at(-1)).toBe(false)
  })

  it('no price stated, and none comes: the bar says so for this line', async () => {
    terms = null
    const passage = tapped(sentence(1_489)) as ChosenLine
    const { said } = press(passage, null)
    await vi.waitFor(() =>
      expect(said.at(-1)).toEqual({ line: passage, words: NO_PRICE_YET })
    )
    expect(page.sheets).toEqual([])
    expect(next).not.toHaveBeenCalled()
  })
})

// What a page of an earlier release does with a longer record than it knows,
// and this one with a longer one still.
describe('a kept record with more than this page takes', () => {
  const record = (text: string, more = {}) =>
    JSON.stringify({
      v: 1,
      savedAt: Date.now(),
      signedIn: true,
      account: 'u1',
      intent: {
        kind: 'tip',
        path: PATH,
        articleId: 'a1',
        passage: { text, startOffset: 0, endOffset: text.length },
        amount: PRICE,
        writer: 'Tomás Reyes',
      },
      ...more,
    })

  it('control: the longest it takes comes back', () => {
    sessionStorage.setItem(INTENT_KEY, record(sentence(5_000)))
    expect(takeIntent('tip', PATH, 'u1')).not.toBeNull()
  })

  it.each([
    ['words', () => record(sentence(5_001))],
    ['anything else', () => record('A line.', { more: 'x'.repeat(40_000) })],
  ])('%s: it is dropped, and no tip comes of it', (_name, kept) => {
    sessionStorage.setItem(INTENT_KEY, kept())
    expect(takeIntent('tip', PATH, 'u1')).toBeNull()
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
  })

  it('a long one ends after half an hour, as every kept one', () => {
    sessionStorage.setItem(INTENT_KEY, record(sentence(5_000)))
    expect(
      takeIntent('tip', PATH, 'u1', Date.now() + INTENT_TTL_MS + 1_000)
    ).toBeNull()
    expect(sessionStorage.getItem(INTENT_KEY)).toBeNull()
  })
})
