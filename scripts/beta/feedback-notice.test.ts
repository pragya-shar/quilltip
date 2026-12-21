/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import {
  FEEDBACK_COUNT_CAP,
  FEEDBACK_NOTICE_LIMIT_PER_HOUR,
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
  return { userId, person: t.withIdentity({ subject: `${userId}|session` }) }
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

test('notices stop at the hourly total while rows are still stored', async () => {
  const t = newTest()
  configure()
  // Five people, five each: the per-person feedback limit is five an hour.
  const people = await Promise.all(
    ['ana', 'ben', 'cy', 'dee', 'eli'].map((name) => seedPerson(t, name))
  )
  const total = FEEDBACK_NOTICE_LIMIT_PER_HOUR + 1
  for (let i = 0; i < total; i++) {
    await people[i % people.length]!.person.mutation(api.feedback.submit, {
      category: 'idea',
      message: MESSAGE,
    })
    await flush(t)
  }
  expect(FEEDBACK_NOTICE_LIMIT_PER_HOUR).toBe(20)
  expect(await feedbackRows(t)).toHaveLength(total)
  expect(calls).toHaveLength(FEEDBACK_NOTICE_LIMIT_PER_HOUR)
  expect(lines).toEqual([
    JSON.stringify(['[feedback] notice not sent', { reason: 'limit' }]),
  ])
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
  delete process.env.SITE_URL
})
