/// <reference types="vite/client" />
// Today over one hour, from the page's own read to the backend's answer:
// the backend is asked one thing for the whole hour, and what is published or
// hidden within the hour still shows at the next minute.
import type { FunctionArgs } from 'convex/server'
import { convexTest } from 'convex-test'
import { beforeEach, expect, test, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'

const modules = import.meta.glob('../../convex/**/*.ts')
type Question = FunctionArgs<typeof api.today.opening>
const backend = vi.hoisted(() => ({
  ask: (_args: Question): Promise<unknown> =>
    Promise.reject(new Error('no backend')),
  asked: [] as Question[],
}))

// The page's own copy: one for each set of arguments, none reused for others.
vi.mock('next/cache', () => ({
  unstable_cache: (read: (...args: unknown[]) => Promise<unknown>) => {
    const kept = new Map<string, unknown>()
    return async (...args: unknown[]) => {
      const key = JSON.stringify(args)
      if (!kept.has(key)) kept.set(key, await read(...args))
      return kept.get(key)
    }
  },
}))
vi.mock('../../lib/seo/publicQuery', () => ({
  publicQuery: async (_limit: number, _ref: unknown, args: Question) => {
    backend.asked.push(args)
    return backend.ask(args)
  },
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const body = (slug: string) => ({
  type: 'doc',
  content: Array.from({ length: 12 }, (_, i) => ({
    type: 'paragraph',
    content: [
      {
        type: 'text',
        text: `The lamp in ${slug} part ${i + 1} burned all night. The ledger sat in the drawer under the bread. Nobody came to read it by morning.`,
      },
    ],
  })),
})

/** An hour of its own for each case, so no copy is left from another. */
let hour = 1000 * 24
let starts = 0
beforeEach(() => {
  hour += 24
  starts = hour * HOUR
  backend.asked = []
})

async function world() {
  const { readToday } = await import('../../components/today/data')
  const t = convexTest(schema, modules)
  backend.ask = (args) => t.query(api.today.opening, args)
  const publish = (name: string, publishedAt: number) =>
    t.run(async (ctx) => {
      const authorId = await ctx.db.insert('users', {
        username: name,
        createdAt: 1,
        updatedAt: 1,
      })
      return ctx.db.insert('articles', {
        slug: name,
        title: `Title ${name}`,
        content: body(name),
        published: true,
        publishedAt,
        authorId,
        authorUsername: name,
        createdAt: 1,
        updatedAt: 1,
      })
    })
  const change = (id: Id<'articles'>, to: Partial<Doc<'articles'>>) =>
    t.run((ctx) => ctx.db.patch(id, to))
  /** What the page shows when it is drawn at `at`. */
  const page = async (at: number, skip: readonly string[]) => {
    const data = await readToday(at, skip)
    if (data.status !== 'ready') throw new Error('Today did not answer')
    return data.result
  }
  return { publish, change, page }
}
const titles = (r: {
  opening: { title: string } | null
  more: { title: string }[]
}) => [r.opening!.title, ...r.more.map(({ title }) => title)].sort()

// A reader with no skip list, and one who has read `mira`: that article is
// then in no list, but it is in the question.
const READERS = [
  ['no skip list', false],
  ['a skip list', true],
] as const

test.each(READERS)(
  'the first and the last minute of an hour ask one question and show one answer: %s',
  async (_name, skips) => {
    const { publish, page } = await world()
    await publish('noor', starts - 3 * HOUR)
    const mira = await publish('mira', starts - 2 * HOUR)
    await publish('ines', starts - HOUR)
    const skip = skips ? [mira] : []
    const first = await page(starts, skip)
    const last = await page(starts + 59 * MINUTE, skip)
    expect(last).toEqual(first)
    expect(titles(first)).toEqual(
      skips
        ? ['Title ines', 'Title noor']
        : ['Title ines', 'Title mira', 'Title noor']
    )
    expect(backend.asked).toHaveLength(2)
    expect(backend.asked[1]).toEqual(backend.asked[0])
  }
)

test.each(READERS)(
  'an article published or hidden within the hour shows so at the next minute, on the same question: %s',
  async (_name, skips) => {
    const { publish, change, page } = await world()
    const noor = await publish('noor', starts - 3 * HOUR)
    const mira = await publish('mira', starts - 2 * HOUR)
    const skip = skips ? [mira] : []
    const own = skips ? ['Title noor'] : ['Title mira', 'Title noor']
    expect(titles(await page(starts + 10 * MINUTE, skip))).toEqual(own)

    await publish('ines', starts + 10 * MINUTE + 20_000)
    expect(titles(await page(starts + 11 * MINUTE, skip))).toEqual(
      ['Title ines', ...own].sort()
    )

    await change(noor, { published: false })
    expect(titles(await page(starts + 12 * MINUTE, skip))).toEqual(
      ['Title ines', ...own.filter((title) => title !== 'Title noor')].sort()
    )
    expect(backend.asked).toHaveLength(3)
    expect(
      new Set(backend.asked.map((args) => JSON.stringify(args))).size
    ).toBe(1)
  }
)

test.each(READERS)(
  'the first minute of the next hour asks a new question: %s',
  async (_name, skips) => {
    const { publish, page } = await world()
    await publish('noor', starts - 3 * HOUR)
    const mira = await publish('mira', starts - 2 * HOUR)
    const skip = skips ? [mira] : []
    const before = await page(starts + HOUR - 1, skip)
    const after = await page(starts + HOUR, skip)
    expect(before.window).toEqual({
      index: hour,
      startsAt: starts,
      endsAt: starts + HOUR,
    })
    expect(after.window.index).toBe(hour + 1)
    expect(backend.asked.map(({ at }) => at)).toEqual([
      starts + HOUR - 1,
      starts + 2 * HOUR - 1,
    ])
  }
)
