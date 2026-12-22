import { expect, it } from 'vitest'

import { toReadArticle } from '@/components/read/readModel'

const SOURCES = { storageOrigin: 'https://quiet-otter-123.convex.cloud' }
const stored = (id: string) => `${SOURCES.storageOrigin}/api/storage/${id}`

/** The address the article draws for its writer. */
function drawn(avatar: string | null, avatarSmall?: string | null) {
  return toReadArticle(
    {
      _id: 'a1',
      slug: 'light',
      title: 'The last keeper',
      author: { id: 'u1', username: 'noor', avatar, avatarSmall },
    },
    0,
    SOURCES
  ).writer.avatar
}

it("draws the small copy of the writer's photo where there is one, else the photo (#405)", () => {
  expect(drawn(stored('photo'), stored('small'))).toBe(stored('small'))
  expect(drawn(stored('photo'), null)).toBe(stored('photo'))
  // A backend from before the copies sends no field.
  expect(drawn(stored('photo'))).toBe(stored('photo'))
  // The copy's address is under the same image rule as the photo's.
  expect(drawn(stored('photo'), 'https://logger.example/a.jpg')).toBe(
    stored('photo')
  )
  expect(drawn(null, null)).toBeNull()
})
