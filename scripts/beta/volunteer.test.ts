/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')
// The in-memory scheduler uses setTimeout, whose real delay limit is
// shorter than the 90-day retention window.
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})
const setup = () => convexTest(schema, modules)
const input = {
  email: ' Reader@Example.test ',
  role: 'reader',
  device: 'iphone',
  consent: 'pilot-contact-v1',
  website: '',
} as const
const rows = (t: ReturnType<typeof setup>) =>
  t.run((ctx) => ctx.db.query('pilotVolunteers').collect())

test('study contact is separate from the waitlist, private and immutable on repeat', async () => {
  const t = setup()
  await t.mutation(api.waitlist.join, { email: input.email, elapsedMs: 6000 })
  expect(await rows(t)).toEqual([])
  const first = await t.mutation(api.waitlist.volunteer, input)
  const before = await rows(t)
  expect(before).toHaveLength(1)
  expect(before[0]).toMatchObject({
    email: 'Reader@Example.test',
    role: 'reader',
    device: 'iphone',
    consent: 'pilot-contact-v1',
    consentAt: expect.any(Number),
  })
  const repeat = await t.mutation(api.waitlist.volunteer, {
    ...input,
    email: 'reader@example.test',
    role: 'writer',
    device: 'android',
  })
  expect(repeat).toEqual(first)
  expect(first).toEqual({ ok: true })
  expect(await rows(t)).toEqual(before)
  await t.mutation(api.waitlist.volunteer, {
    ...input,
    email: 'other@example.test',
    role: 'writer',
    device: 'android',
  })
  expect(await t.query(internal.waitlist.list, {})).toHaveLength(1)
})

test('requires one valid address, the specific opt-in and an empty bot field', async () => {
  const t = setup()
  await expect(
    t.mutation(api.waitlist.volunteer, { ...input, email: 'a,b@example.test' })
  ).rejects.toThrow('valid email')
  await expect(
    // @ts-expect-error the public endpoint must also refuse missing consent at runtime
    t.mutation(api.waitlist.volunteer, { ...input, consent: undefined })
  ).rejects.toThrow()
  expect(
    await t.mutation(api.waitlist.volunteer, { ...input, website: 'bot' })
  ).toEqual({ ok: true })
  expect(await rows(t)).toEqual([])
})

test('a full minute blocks new and duplicate requests equally', async () => {
  const t = setup()
  for (let i = 0; i < 15; i++) await t.mutation(api.waitlist.volunteer, input)
  for (const email of [input.email, 'other@example.test'])
    await expect(
      t.mutation(api.waitlist.volunteer, { ...input, email })
    ).rejects.toThrow('try again')
  expect(await rows(t)).toHaveLength(1)
})

test('withdrawal and expiry never remove a newer signup for the same address', async () => {
  const t = setup()
  await t.mutation(api.waitlist.volunteer, input)
  const [first] = await rows(t)
  await t.mutation(internal.waitlist.expireVolunteer, { id: first!._id })
  expect(await rows(t)).toHaveLength(0)
  vi.advanceTimersByTime(10000)
  await t.mutation(api.waitlist.volunteer, input)
  await t.mutation(internal.waitlist.expireVolunteer, { id: first!._id })
  expect(await rows(t)).toHaveLength(1)
  const jobs = await t.run((ctx) =>
    ctx.db.system.query('_scheduled_functions').collect()
  )
  expect(jobs).toHaveLength(2)
  expect(jobs[1]!.scheduledTime).toBe(Date.now() + 90 * 86400000)
  expect(jobs[1]!.args).toEqual([{ id: (await rows(t))[0]!._id }])
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await rows(t)).toHaveLength(0)
})
