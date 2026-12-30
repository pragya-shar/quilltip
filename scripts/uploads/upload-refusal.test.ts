/**
 * What the page is told when an upload does not go through: a picture the
 * endpoint refuses is told apart from any other failure, by the code of the
 * answer and never by its text.
 */
import type { ConvexReactClient } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PICTURE_REFUSED,
  PICTURE_REFUSED_COPY,
} from '@/lib/security/pictureRefusal'
import { uploadAvatarFile, uploadFile } from '@/lib/upload'

let answer: { status: number; text: string } | 'lost'

class AnsweredRequest extends EventTarget {
  upload = new EventTarget()
  status = 0
  responseText = ''
  open() {}
  setRequestHeader() {}
  send() {
    if (answer === 'lost') return void this.dispatchEvent(new Event('error'))
    this.status = answer.status
    this.responseText = answer.text
    this.dispatchEvent(new Event('load'))
  }
}

const mutation = vi.fn()
const client = {
  action: async () => ({ url: '/upload', token: 'token' }),
  mutation,
} as unknown as ConvexReactClient

beforeEach(() => {
  mutation.mockReset()
  vi.stubGlobal('XMLHttpRequest', AnsweredRequest)
})
afterEach(() => vi.unstubAllGlobals())

const file = new File(['image'], 'one.png', { type: 'image/png' })

describe.each([
  ['an article picture', () => uploadFile(file, client)],
  ['a profile photo', () => uploadAvatarFile(file, client)],
])('%s', (_, upload) => {
  it('refused by its code: the same file cannot go through', async () => {
    answer = { status: 400, text: JSON.stringify({ code: PICTURE_REFUSED }) }
    expect(await upload()).toEqual({
      success: false,
      error: PICTURE_REFUSED_COPY,
      refused: true,
    })
    expect(mutation).not.toHaveBeenCalled()
  })

  it.each([
    ['a lost connection', 'lost' as const],
    ['a refusal with no code', { status: 400, text: 'Upload must be a PNG' }],
    ['an empty refusal', { status: 400, text: 'null' }],
    [
      'the code with another status',
      { status: 500, text: JSON.stringify({ code: PICTURE_REFUSED }) },
    ],
    [
      'a session that ended',
      { status: 401, text: '{"code":"SESSION_EXPIRED"}' },
    ],
  ])('%s: the same file can still go through', async (_name, given) => {
    answer = given
    const result = await upload()
    expect(result.success).toBe(false)
    expect(result.refused).toBeUndefined()
    expect(result.error).not.toBe(PICTURE_REFUSED_COPY)
  })
})
