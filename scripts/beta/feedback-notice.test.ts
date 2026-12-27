/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { testReader } from '../chain/fixtures/liveCaller'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  FEEDBACK_COUNT_CAP,
  FEEDBACK_NOTICE_DAILY_BUDGET,
  FEEDBACK_NOTICE_TIMEOUT_MS,
} from '../../convex/feedback'
import { deliverResetEmail } from '../../convex/lib/passwordResetEmail'

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type T = ReturnType<typeof newTest>

const NOTICE_TO = 'support-inbox@example.test'
const MESSAGE = 'The reading list forgot my place in the essay.'

type Call = { url: string; init: RequestInit }
let calls: Call[] = []
let lines: string[] = []

function stubProvider(respond: () => Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return respond()
    })
  )
}

beforeEach(() => {
  calls = []
  lines = []
  stubProvider(async () => new Response('{}', { status: 200 }))
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(JSON.stringify(args))
    })
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete process.env.SUPPORT_NOTICE_TO
  delete process.env.AUTH_RESEND_KEY
  delete process.env.AUTH_EMAIL_FROM
  delete process.env.SITE_URL
  vi.useRealTimers()
})

function configure() {
  process.env.SUPPORT_NOTICE_TO = NOTICE_TO
  process.env.AUTH_RESEND_KEY = 'test-key'
}

async function flush(t: T) {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await t.finishInProgressScheduledFunctions()
}

async function seedPerson(t: T, username: string) {
  const userId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: `${username}@example.test`,
      username,
      createdAt: 1,
      updatedAt: 1,
    })
  )
  return { userId, person: testReader(t, userId) }
}

async function scheduledNotices(t: T) {
  const jobs = await t.run((ctx) =>
    ctx.db.system.query('_scheduled_functions').collect()
  )
  return jobs
    .filter((job) => job.name.includes('sendNotice'))
    .map((job) => job.args)
}

async function feedbackRows(t: T) {
  return t.run((ctx) => ctx.db.query('feedback').collect())
}

test('submit schedules one notice that carries only the kind', async () => {
  const t = newTest()
  const { person } = await seedPerson(t, 'reader')
  const cases = [
    [undefined, 'feedback'],
    ['/you', 'feedback'],
    ['/you/delete/more', 'feedback'],
    ['/you/delete', 'deletion'],
    ['/you/delete?from=sheet#top', 'deletion'],
  ] as const
  for (const [pagePath, kind] of cases) {
    const before = (await scheduledNotices(t)).length
    expect(
      await person.mutation(api.feedback.submit, {
        category: 'other',
        message: MESSAGE,
        pagePath,
      })
    ).toEqual({ ok: true })
    const notices = await scheduledNotices(t)
    expect(notices).toHaveLength(before + 1)
    expect(notices.at(-1)).toEqual([{ kind }])
  }
  // Let the notices run here, not inside the next test.
  await flush(t)
})

test('without a destination nothing is sent and one fixed line is written', async () => {
  const t = newTest()
  process.env.AUTH_RESEND_KEY = 'test-key'
  const { person } = await seedPerson(t, 'reader')
  await person.mutation(api.feedback.submit, {
    category: 'bug',
    message: MESSAGE,
  })
  await flush(t)
  expect(calls).toEqual([])
  expect(lines).toEqual([JSON.stringify(['[feedback] notice not configured'])])
  expect(await feedbackRows(t)).toHaveLength(1)

  process.env.SUPPORT_NOTICE_TO = '   '
  await person.mutation(api.feedback.submit, {
    category: 'bug',
    message: MESSAGE,
  })
  await flush(t)
  expect(calls).toEqual([])
  expect(lines).toHaveLength(2)
  expect(lines[1]).toBe(lines[0])
})

test('with a destination one fixed mail goes out with nothing about the sender', async () => {
  const t = newTest()
  configure()
  const { userId, person } = await seedPerson(t, 'quietreader')
  await person.mutation(api.feedback.submit, {
    category: 'other',
    message: MESSAGE,
    pagePath: '/you/delete',
  })
  await flush(t)
  expect(calls).toHaveLength(1)
  const [row] = await feedbackRows(t)
  const call = calls[0]!
  expect(call.url).toBe('https://api.resend.com/emails')
  expect(JSON.parse(String(call.init.body))).toEqual({
    from: 'Quilltip <onboarding@resend.dev>',
    to: [NOTICE_TO],
    subject: 'Quilltip: a deletion request arrived',
    text: expect.stringContaining('feedback table with status new'),
  })
  const payload = JSON.stringify(call)
  for (const secret of [
    MESSAGE,
    'reading list',
    'quietreader',
    'quietreader@example.test',
    userId,
    row!._id,
  ]) {
    expect(payload).not.toContain(secret)
  }
  for (const line of lines) {
    expect(line).not.toContain(NOTICE_TO)
    expect(line).not.toContain(MESSAGE)
    expect(line).not.toContain(userId)
  }

  await person.mutation(api.feedback.submit, {
    category: 'idea',
    message: MESSAGE,
  })
  await flush(t)
  expect(calls).toHaveLength(2)
  expect(JSON.parse(String(calls[1]!.init.body)).subject).toBe(
    'Quilltip: new feedback arrived'
  )
})

test('a provider failure leaves the row stored and logs a reason class only', async () => {
  const t = newTest()
  configure()
  const { person } = await seedPerson(t, 'reader')
  stubProvider(async () => new Response('nope', { status: 500 }))
  expect(
    await person.mutation(api.feedback.submit, {
      category: 'bug',
      message: MESSAGE,
    })
  ).toEqual({ ok: true })
  await flush(t)
  stubProvider(async () => {
    throw new Error(`network down for ${NOTICE_TO}`)
  })
  expect(
    await person.mutation(api.feedback.submit, {
      category: 'bug',
      message: MESSAGE,
    })
  ).toEqual({ ok: true })
  await flush(t)
  expect(calls).toHaveLength(2)
  expect(await feedbackRows(t)).toHaveLength(2)
  expect(lines).toEqual([
    JSON.stringify(['[feedback] notice not sent', { reason: 'rejected' }]),
    JSON.stringify(['[feedback] notice not sent', { reason: 'error' }]),
  ])
})

test('a slow provider does not hold up the submit', async () => {
  const t = newTest()
  configure()
  const { person } = await seedPerson(t, 'reader')
  let release: (response: Response) => void = () => undefined
  stubProvider(() => new Promise<Response>((resolve) => (release = resolve)))
  expect(
    await person.mutation(api.feedback.submit, {
      category: 'bug',
      message: MESSAGE,
    })
  ).toEqual({ ok: true })
  expect(await feedbackRows(t)).toHaveLength(1)
  await new Promise((resolve) => setTimeout(resolve, 0))
  release(new Response('{}', { status: 200 }))
  await t.finishInProgressScheduledFunctions()
  expect(calls).toHaveLength(1)
})

// Five people: the per-person feedback limit is five an hour.
async function seedPeople(t: T) {
  return Promise.all(
    ['ana', 'ben', 'cy', 'dee', 'eli'].map((name) => seedPerson(t, name))
  )
}

const turns = new WeakMap<object, number>()

async function submitMany(
  t: T,
  people: Awaited<ReturnType<typeof seedPeople>>,
  n: number,
  pagePath?: string
) {
  for (let i = 0; i < n; i++) {
    // Take turns across calls, so no one passes their own hourly limit.
    const turn = turns.get(people) ?? 0
    turns.set(people, turn + 1)
    await people[turn % people.length]!.person.mutation(api.feedback.submit, {
      category: 'idea',
      message: MESSAGE,
      pagePath,
    })
    await flush(t)
  }
}

function subjects() {
  return calls.map((call) => JSON.parse(String(call.init.body)).subject)
}

const LIMIT_LINE = JSON.stringify([
  '[feedback] notice not sent',
  { reason: 'limit' },
])

test('each kind stops at its daily budget while rows are still stored', async () => {
  const t = newTest()
  configure()
  const people = await seedPeople(t)
  expect(FEEDBACK_NOTICE_DAILY_BUDGET).toEqual({ deletion: 10, feedback: 10 })
  await submitMany(t, people, 11)
  expect(calls).toHaveLength(10)
  expect(lines).toEqual([LIMIT_LINE])
  await submitMany(t, people, 11, '/you/delete')
  expect(calls).toHaveLength(20)
  expect(subjects().filter((s) => s.includes('deletion'))).toHaveLength(10)
  expect(lines).toEqual([LIMIT_LINE, LIMIT_LINE])
  expect(await feedbackRows(t)).toHaveLength(22)
})

test('a burst of ordinary feedback leaves the deletion notices untouched', async () => {
  const t = newTest()
  configure()
  const people = await seedPeople(t)
  await submitMany(t, people, 12)
  expect(calls).toHaveLength(10)
  await submitMany(t, people, 1, '/you/delete')
  expect(calls).toHaveLength(11)
  expect(subjects().at(-1)).toBe('Quilltip: a deletion request arrived')
})

test('a spent budget opens again after a day, not before', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const start = Date.UTC(2026, 0, 5, 9)
  vi.setSystemTime(start)
  const t = newTest()
  configure()
  const people = await seedPeople(t)
  await submitMany(t, people, 11)
  expect(calls).toHaveLength(10)
  vi.setSystemTime(start + 23 * 60 * 60 * 1000)
  await submitMany(t, people, 1)
  expect(calls).toHaveLength(10)
  vi.setSystemTime(start + 24 * 60 * 60 * 1000)
  await submitMany(t, people, 1)
  expect(calls).toHaveLength(11)
  expect(lines).toEqual([LIMIT_LINE, LIMIT_LINE])
})

test('without the provider key nothing is sent and no budget is used', async () => {
  const t = newTest()
  process.env.SUPPORT_NOTICE_TO = NOTICE_TO
  const { person } = await seedPerson(t, 'reader')
  await person.mutation(api.feedback.submit, {
    category: 'bug',
    message: MESSAGE,
  })
  await flush(t)
  expect(calls).toEqual([])
  expect(lines).toEqual([
    JSON.stringify(['[feedback] notice not sent', { reason: 'unavailable' }]),
  ])
  const counters = await t.run((ctx) => ctx.db.query('rateLimits').collect())
  expect(
    counters.filter((row) => row.key.startsWith('feedback-notice'))
  ).toEqual([])
})

test('a limiter that fails ends in one fixed line and no mail', async () => {
  const t = newTest()
  configure()
  const { person } = await seedPerson(t, 'reader')
  // Two counter rows under one key make the limiter's lookup throw.
  await t.run(async (ctx) => {
    for (let i = 0; i < 2; i++) {
      await ctx.db.insert('rateLimits', {
        key: 'feedback-notice:feedback',
        windowStart: Date.now(),
        count: 0,
      })
    }
  })
  expect(
    await person.mutation(api.feedback.submit, {
      category: 'bug',
      message: MESSAGE,
    })
  ).toEqual({ ok: true })
  await flush(t)
  expect(calls).toEqual([])
  expect(await feedbackRows(t)).toHaveLength(1)
  expect(lines).toEqual([
    JSON.stringify(['[feedback] notice not sent', { reason: 'error' }]),
  ])
})

test('a provider that never answers is given up after the timeout', async () => {
  const t = newTest()
  configure()
  const { person } = await seedPerson(t, 'reader')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  stubProvider(
    () =>
      new Promise<Response>((_, reject) => {
        const signal = calls.at(-1)?.init.signal
        if (!signal) return reject(new Error('no signal'))
        signal.addEventListener('abort', () => reject(signal.reason))
      })
  )
  expect(
    await person.mutation(api.feedback.submit, {
      category: 'bug',
      message: MESSAGE,
    })
  ).toEqual({ ok: true })
  await vi.advanceTimersByTimeAsync(0)
  await vi.waitFor(() => expect(calls).toHaveLength(1), { interval: 1 })
  expect(lines).toEqual([])
  await vi.advanceTimersByTimeAsync(FEEDBACK_NOTICE_TIMEOUT_MS)
  vi.useRealTimers()
  await t.finishInProgressScheduledFunctions()
  expect(lines).toEqual([
    JSON.stringify(['[feedback] notice not sent', { reason: 'timeout' }]),
  ])
  expect(await feedbackRows(t)).toHaveLength(1)
})

test('a queued notice holds nothing personal for another version to print', async () => {
  const t = newTest()
  configure()
  const { userId, person } = await seedPerson(t, 'quietreader')
  await person.mutation(api.feedback.submit, {
    category: 'other',
    message: MESSAGE,
    pagePath: '/you/delete',
  })
  const [row] = await feedbackRows(t)
  const jobs = await t.run((ctx) =>
    ctx.db.system.query('_scheduled_functions').collect()
  )
  expect(jobs.map((job) => [job.name, job.args])).toEqual([
    ['feedback:sendNotice', [{ kind: 'deletion' }]],
  ])
  const stored = JSON.stringify(jobs)
  for (const secret of [MESSAGE, 'quietreader', NOTICE_TO, userId, row!._id]) {
    expect(stored).not.toContain(secret)
  }
  await flush(t)
})

test('counts returns numbers only, each with a cap flag', async () => {
  const t = newTest()
  const { userId } = await seedPerson(t, 'reader')
  const insert = (
    status: 'new' | 'reviewed',
    pagePath: string | undefined,
    n: number
  ) =>
    t.run(async (ctx) => {
      for (let i = 0; i < n; i++) {
        await ctx.db.insert('feedback', {
          userId,
          category: 'other',
          message: MESSAGE,
          pagePath,
          status,
          createdAt: i,
        })
      }
    })
  await insert('new', '/write', 3)
  await insert('new', '/you/delete', 2)
  await insert('reviewed', '/you/delete', 4)
  expect(await t.query(internal.feedback.counts, {})).toEqual({
    new: { count: 5, capped: false },
    reviewed: { count: 4, capped: false },
    newDeletionRequests: { count: 2, capped: false },
  })

  await insert('new', '/write', FEEDBACK_COUNT_CAP - 5)
  expect(await t.query(internal.feedback.counts, {})).toEqual({
    new: { count: 1_000, capped: false },
    reviewed: { count: 4, capped: false },
    newDeletionRequests: { count: 2, capped: false },
  })
  await insert('new', '/write', 1)
  expect(await t.query(internal.feedback.counts, {})).toEqual({
    new: { count: 1_000, capped: true },
    reviewed: { count: 4, capped: false },
    newDeletionRequests: { count: 2, capped: true },
  })
})

test('the reset mail request is the same request it was', async () => {
  const send = async () => {
    calls = []
    await deliverResetEmail('writer@example.test', '12345678')
    expect(calls).toHaveLength(1)
    return calls[0]!
  }
  process.env.AUTH_RESEND_KEY = 'test-key'
  process.env.SITE_URL = 'https://app.example.test'
  const text = [
    'Someone asked to reset the password for this Quilltip account.',
    '',
    'Your reset code is 12345678. It expires in 15 minutes and works once.',
    '',
    'Reset your password: https://app.example.test/signin/reset#code=12345678',
    '',
    'If you did not ask for this, ignore this email. Your password stays the same.',
  ].join('\n')
  const expected = (from: string) => ({
    url: 'https://api.resend.com/emails',
    init: {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-key',
        'Content-Type': 'application/json',
      },
      body: `{"from":${JSON.stringify(from)},"to":["writer@example.test"],"subject":"Your Quilltip password reset code","text":${JSON.stringify(text)}}`,
    },
  })
  const plain = await send()
  expect(JSON.stringify(plain)).toBe(
    JSON.stringify(expected('Quilltip <onboarding@resend.dev>'))
  )
  process.env.AUTH_EMAIL_FROM = 'Quilltip <no-reply@example.test>'
  const configured = await send()
  expect(JSON.stringify(configured)).toBe(
    JSON.stringify(expected('Quilltip <no-reply@example.test>'))
  )
})
