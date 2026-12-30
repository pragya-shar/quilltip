/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import {
  handleBaseFromName,
  isGeneratedHandle,
} from '../../lib/profile/handleRules'
import {
  profileBioError,
  profileNameError,
} from '../../lib/profile/profileRules'

const modules = import.meta.glob('../../convex/**/*.ts')

async function setup(name = 'Anaïs O’Neil') {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const writer = await ctx.db.insert('users', {
      email: 'new@example.test',
      name,
      username: 'q6da1413b91a046bf95c',
      usernameLower: 'q6da1413b91a046bf95c',
      bio: 'Old bio',
      createdAt: 1,
      updatedAt: 1,
    })
    const other = await ctx.db.insert('users', {
      email: 'taken@example.test',
      name: 'Someone else',
      username: 'anais_oneil',
      usernameLower: 'anais_oneil',
      createdAt: 1,
      updatedAt: 1,
    })
    return { writer, other }
  })
  const writer = testReader(t, ids.writer)
  return { t, ids, writer }
}

test('generated handles are recognised, chosen ones are not', () => {
  expect(isGeneratedHandle('q6da1413b91a046bf95c')).toBe(true)
  expect(isGeneratedHandle('Pragya')).toBe(false)
  expect(isGeneratedHandle('q6da1413b91a046bf95')).toBe(false)
  // A passkey account's handle (also its passkey's saved name).
  expect(isGeneratedHandle('reader_k7m2p')).toBe(true)
  expect(isGeneratedHandle('reader_k7m2')).toBe(false)
  expect(isGeneratedHandle('reader_k7m0p')).toBe(false)
  expect(isGeneratedHandle('reader_anna')).toBe(false)
})

test.each([
  ['Anaïs O’Neil', 'anais_oneil'],
  ['  Jess   Lee  ', 'jess_lee'],
  ['李', null],
  ['Al', null],
  ['A'.repeat(40), 'a'.repeat(28)],
])('handleBaseFromName(%s)', (name, base) => {
  expect(handleBaseFromName(name)).toBe(base)
})

test('profile field rules match the settings form', () => {
  expect(profileNameError('  ')).toBe('Enter the name readers will see.')
  expect(profileNameError('a'.repeat(51))).toBe(
    'Display name can be up to 50 characters.'
  )
  expect(profileNameError('Pragya')).toBeNull()
  expect(profileBioError('a'.repeat(501))).toBe(
    'Bio can be up to 500 characters.'
  )
  expect(profileBioError('a'.repeat(500))).toBeNull()
})

test('the suggestion skips taken handles and needs sign-in', async () => {
  const { t, writer } = await setup()
  await expect(t.query(api.handles.suggestHandle, {})).rejects.toThrow(
    'Not authenticated'
  )
  expect(await writer.query(api.handles.suggestHandle, {})).toEqual({
    handle: 'anais_oneil2',
  })
})

test('the suggestion is the current handle once the writer chose one', async () => {
  const { writer } = await setup()
  await writer.mutation(api.handles.changeHandle, { handle: 'Anais' })
  expect(await writer.query(api.handles.suggestHandle, {})).toEqual({
    handle: 'Anais',
  })
})

test('the suggestion is empty when the name has nothing usable', async () => {
  const { writer } = await setup('李')
  expect(await writer.query(api.handles.suggestHandle, {})).toEqual({
    handle: null,
  })
})

test('updateProfile saves a trimmed name and bio, and clears an empty bio', async () => {
  const { t, ids, writer } = await setup()
  await writer.mutation(api.users.updateProfile, {
    name: '  Anaïs  ',
    bio: '  Essays on paper.  ',
  })
  let user = await t.run((ctx) => ctx.db.get(ids.writer))
  expect(user).toMatchObject({ name: 'Anaïs', bio: 'Essays on paper.' })

  await writer.mutation(api.users.updateProfile, { bio: '   ' })
  user = await t.run((ctx) => ctx.db.get(ids.writer))
  expect(user?.bio).toBeUndefined()
  expect(user?.name).toBe('Anaïs')
})

test('updateProfile rejects invalid fields on the server', async () => {
  const { t, ids, writer } = await setup()
  await expect(
    writer.mutation(api.users.updateProfile, { name: ' ' })
  ).rejects.toThrow('Enter the name readers will see.')
  await expect(
    writer.mutation(api.users.updateProfile, { name: 'a'.repeat(51) })
  ).rejects.toThrow('Display name can be up to 50 characters.')
  await expect(
    writer.mutation(api.users.updateProfile, { bio: 'a'.repeat(501) })
  ).rejects.toThrow('Bio can be up to 500 characters.')
  await expect(
    t.mutation(api.users.updateProfile, { name: 'Intruder' })
  ).rejects.toThrow('Not authenticated')

  const user = await t.run((ctx) => ctx.db.get(ids.writer))
  expect(user).toMatchObject({ name: 'Anaïs O’Neil', bio: 'Old bio' })
})

test('updateProfile keeps a writer’s links by the one rule, and an empty list removes them', async () => {
  const { t, ids, writer } = await setup()
  const links = async () =>
    (await t.run((ctx) => ctx.db.get(ids.writer)))?.links
  await writer.mutation(api.users.updateProfile, {
    links: ['https://Nora.example', '', 'https://social.example/@nora'],
  })
  const kept = ['https://nora.example/', 'https://social.example/@nora']
  expect(await links()).toEqual(kept)
  // Another part of the profile leaves them alone.
  await writer.mutation(api.users.updateProfile, { bio: 'New' })
  expect(await links()).toEqual(kept)

  for (const [bad, said] of [
    [['http://nora.example/'], 'Enter a full link starting with https://'],
    [['javascript:alert(1)'], 'Enter a full link starting with https://'],
    [
      ['https://nora.example/', 'https://nora@other.example/'],
      'Enter a full link starting with https://',
    ],
    [
      [`https://nora.example/${'a'.repeat(200)}`],
      'A link can be up to 200 characters.',
    ],
    [Array(5).fill('https://nora.example/'), 'You can add up to 4 links.'],
  ] as const)
    await expect(
      // The name beside a refused link is not saved either.
      writer.mutation(api.users.updateProfile, {
        name: 'Half',
        links: [...bad],
      })
    ).rejects.toThrow(said)
  expect(await links()).toEqual(kept)
  await expect(
    t.mutation(api.users.updateProfile, { links: ['https://a.example/'] })
  ).rejects.toThrow('Not authenticated')

  await writer.mutation(api.users.updateProfile, { links: [''] })
  const row = await t.run((ctx) => ctx.db.get(ids.writer))
  expect(row).not.toHaveProperty('links')
  expect(row?.name).toBe('Anaïs O’Neil')
})

test('no read by a name alone gives anyone’s links', async () => {
  const { t, writer } = await setup()
  const links = ['https://nora.example/']
  await writer.mutation(api.users.updateProfile, { links })
  const username = 'q6da1413b91a046bf95c'
  const byName = await t.query(api.users.getUserByUsername, { username })
  expect(byName).toMatchObject({ username })
  expect(byName).not.toHaveProperty('links')
  expect(await writer.query(api.users.getCurrentUser, {})).toMatchObject({
    links,
  })
})

test('updateProfile only changes the signed-in writer', async () => {
  const { t, ids, writer } = await setup()
  await writer.mutation(api.users.updateProfile, { name: 'Mine' })
  const other = await t.run((ctx) => ctx.db.get(ids.other))
  expect(other?.name).toBe('Someone else')
})

test('completing setup marks only the signed-in writer', async () => {
  const { t, ids, writer } = await setup()
  await expect(t.mutation(api.users.completeOnboarding, {})).rejects.toThrow(
    'Not authenticated'
  )
  await writer.mutation(api.users.completeOnboarding, {})
  const [mine, other] = await t.run(async (ctx) => [
    await ctx.db.get(ids.writer),
    await ctx.db.get(ids.other),
  ])
  expect(mine?.onboardingCompleted).toBe(true)
  expect(other?.onboardingCompleted).toBeUndefined()
  expect(await writer.query(api.users.getCurrentUser, {})).toMatchObject({
    onboardingCompleted: true,
  })
})

test('the welcome route is reserved as a handle', async () => {
  const { writer } = await setup()
  expect(
    await writer.query(api.handles.checkHandle, { handle: 'Welcome' })
  ).toEqual({ status: 'invalid', message: 'That handle is reserved.' })
})
