/// <reference types="vite/client" />
// A writer's page that is wrong about its reader (a late or stale reading
// of the sign-in) can offer the writer a tip, or a reader the edit. The
// page decides only what it shows: the server decides what is done.
import { expect, it } from 'vitest'
import { api } from '../../convex/_generated/api'
import {
  as,
  code,
  newWorld,
  prepare,
  seed,
  tableCounts,
  withWalletTipEnv,
} from './wallet-tip-kit'

withWalletTipEnv()

it('refuses the writer’s tip to themselves, and writes nothing', async () => {
  const t = newWorld()
  const s = await seed(t)
  const before = await tableCounts(t)
  expect(await code(prepare(as(t, s.authorId), s.articleId))).toBe('SELF_TIP')
  expect(await tableCounts(t)).toEqual(before)
})

it('never changes the writer for a reader who was shown the edit', async () => {
  const t = newWorld()
  const s = await seed(t)
  const writer = () => t.run((ctx) => ctx.db.get(s.authorId))
  const before = await writer()
  const reader = as(t, s.readerId)
  await reader
    .mutation(api.users.updateProfile, { name: 'Not W', bio: 'Not W.' })
    .catch(() => null)
  await reader
    .mutation(api.handles.changeHandle, { handle: 'not_w' })
    .catch(() => null)
  await reader.mutation(api.users.clearAvatar, {}).catch(() => null)
  expect(await writer()).toEqual(before)
})
