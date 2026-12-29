/// <reference types="vite/client" />
/**
 * The text a writer sees for a refusal from Convex, on the error the Convex
 * client really throws (#633).
 *
 * 1. convex-test runs the real function (`write.publish`, `updateProfile`),
 *    which refuses with a `ConvexError`.
 * 2. Its data is encoded as the function runtime encodes it for the wire
 *    (`convexToJson`), and a stand-in deployment answers the app's own
 *    clients with it: `ConvexReactClient` (the WebSocket client behind
 *    `useMutation` and `lib/upload`) through a fake socket, and
 *    `ConvexHttpClient` through a fake fetch. The clients decode it with
 *    their own code (`jsonToConvex`, `forwardData`, and the
 *    `[CONVEX M(<function>)] … Called by client` wrapper).
 * 3. The test asserts the exact text Write shows (`refusalCode`, then
 *    `publishRefusalWords`, as hooks/write/usePublish reads a refusal).
 *
 * The deployment's message is sent in both forms: a development deployment
 * sends the request id, the error and its stack; a production deployment
 * redacts it to the request id and "Server Error". Only `errorData` carries
 * the refusal in both. No network and no backend: the socket and fetch are
 * in-process.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { convexTest } from 'convex-test'
import { testReader } from '../chain/fixtures/liveCaller'
import { ConvexHttpClient } from 'convex/browser'
import { ConvexReactClient } from 'convex/react'
import { ConvexError, convexToJson, type Value } from 'convex/values'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { refusalCode } from '../../hooks/write/accountPort'
import { publishRefusalWords } from '../../lib/drafts/publishChecks'
import { convexErrorMessage } from '../../lib/feedback/convexErrorMessage'
import {
  AVATAR_SOURCE_REFUSAL,
  imageSourceRefusal,
} from '../../lib/security/imageSourceRefusal'
import { uploadAvatarFile, uploadFile } from '../../lib/upload'

const modules = import.meta.glob('../../convex/**/*.ts')

const OWN = 'https://own-deployment-123.convex.cloud'
const own = `${OWN}/api/storage/5c1e2f0a-uploaded`
const outside = 'https://outside-host.example/pictures/one.png'
const REQUEST_ID = '6a1f0c9e2b7d4e3a'

beforeEach(() => vi.stubEnv('CONVEX_CLOUD_URL', OWN))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** The real refusal: what the function threw, and its data on the wire. */
type Refusal = { error: ConvexError<Value>; errorData: unknown }

async function refusedBy(promise: Promise<unknown>): Promise<Refusal> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(ConvexError)
  const refusal = error as ConvexError<Value>
  // As the function runtime sends `data`: convexToJson, through JSON.
  return {
    error: refusal,
    errorData: JSON.parse(JSON.stringify(convexToJson(refusal.data))),
  }
}

async function setup() {
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'refusal-writer',
      name: 'Refusal Writer',
      stellarAddress: 'G' + 'A'.repeat(55),
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const writer = testReader(t, authorId)
  return { t, writer, authorId }
}

/** The Publish sheet's arguments for a draft with no cover or tags. */
const publishArgs = (
  id: Id<'articles'>,
  baseUpdatedAt: number,
  forAccount: string
) => ({
  id,
  baseUpdatedAt,
  shown: { cover: null, tags: [] },
  forAccount,
})

/** A draft saved through Write. */
async function saveDraft(
  writer: Awaited<ReturnType<typeof setup>>['writer'],
  authorId: Id<'users'>,
  content: unknown,
  title = 'Pictures of words'
) {
  return writer.mutation(api.write.saveDraft, {
    title,
    content,
    forAccount: authorId,
  })
}

/** `write.publish` refusing a draft with an image from another host. */
async function publishRefusal() {
  const { writer, authorId } = await setup()
  const { id, updatedAt } = await saveDraft(writer, authorId, {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Words to read.' }],
      },
      { type: 'resizableImage', attrs: { src: own } },
      { type: 'resizableImage', attrs: { src: outside } },
    ],
  })
  const args = publishArgs(id, updatedAt, authorId)
  return {
    args,
    refusal: await refusedBy(writer.mutation(api.write.publish, args)),
  }
}

/** What Write shows for a publish error (hooks/write/usePublish). */
const writeWords = (error: unknown) => publishRefusalWords(refusalCode(error))

type Deployment = 'development' | 'production'

/** The message a deployment sends with a failed function. */
function serverMessage(deployment: Deployment, error?: Error): string {
  const redacted = `[Request ID: ${REQUEST_ID}] Server Error`
  if (deployment === 'production' || !error) return redacted
  return `${redacted}\nUncaught ${error.stack ?? `${error.name}: ${error.message}`}`
}

/** A failure the deployment sends: its message and, for a ConvexError, data. */
type Failure = { errorMessage: string; errorData?: unknown }

/**
 * A WebSocket that answers every mutation and action with `failure`, for
 * `ConvexReactClient`'s `webSocketConstructor`. Other messages (connect,
 * query set, authentication) get no answer, which the client allows.
 */
function failingSocket(failure: Failure) {
  return class FailingSocket {
    onopen: (() => void) | null = null
    onmessage: ((message: { data: string }) => void) | null = null
    onclose: ((event: { code: number; reason: string }) => void) | null = null
    onerror: ((error: unknown) => void) | null = null
    constructor(readonly url: string) {
      setTimeout(() => this.onopen?.(), 0)
    }
    send(raw: string) {
      const message = JSON.parse(raw) as { type: string; requestId?: number }
      if (message.type !== 'Mutation' && message.type !== 'Action') return
      const response = {
        type:
          message.type === 'Mutation' ? 'MutationResponse' : 'ActionResponse',
        requestId: message.requestId,
        success: false,
        result: failure.errorMessage,
        logLines: [],
        ...(failure.errorData !== undefined
          ? { errorData: failure.errorData }
          : {}),
      }
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(response) }), 0)
    }
    close() {
      setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
    }
  }
}

function reactClient(failure: Failure) {
  return new ConvexReactClient(OWN, {
    webSocketConstructor: failingSocket(failure) as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
    logger: false,
  })
}

/** What `ConvexHttpClient` receives for a failed function: status 560. */
function failingFetch(failure: Failure): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        status: 'error',
        errorMessage: failure.errorMessage,
        logLines: [],
        ...(failure.errorData !== undefined
          ? { errorData: failure.errorData }
          : {}),
      }),
      { status: 560, headers: { 'Content-Type': 'application/json' } }
    )
}

async function thrownBy(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected the call to fail')
    },
    (e: unknown) => e
  )
}

const DEPLOYMENTS: Deployment[] = ['development', 'production']

test.each(DEPLOYMENTS)(
  'publish: the writer sees the refusal alone, from the WebSocket client, on a %s deployment',
  async (deployment) => {
    const { args, refusal } = await publishRefusal()
    const client = reactClient({
      errorMessage: serverMessage(deployment, refusal.error),
      errorData: refusal.errorData,
    })
    try {
      const error = await thrownBy(client.mutation(api.write.publish, args))
      // The client's own error: wrapped, with the request id.
      expect(error).toBeInstanceOf(ConvexError)
      const message = (error as Error).message
      expect(message).toMatch(
        /^\[CONVEX M\(write:publish\)\] \[Request ID: 6a1f0c9e2b7d4e3a\] Server Error/
      )
      expect(message).toMatch(/\n {2}Called by client$/)
      if (deployment === 'production')
        expect(message).not.toContain('outside-host.example')
      // What the Publish sheet shows: the refusal, word for word.
      expect(writeWords(error)).toBe(
        'An image from outside-host.example cannot be used. Images must be uploaded, or come from img.youtube.com, images.unsplash.com, plus.unsplash.com or arweave.net. Nothing was published.'
      )
      expect(writeWords(error)).toBe(
        `${imageSourceRefusal(outside)} Nothing was published.`
      )
    } finally {
      await client.close()
    }
  },
  15_000
)

test.each(DEPLOYMENTS)(
  'publish: the writer sees the refusal alone, from the HTTP client, on a %s deployment',
  async (deployment) => {
    const { args, refusal } = await publishRefusal()
    const client = new ConvexHttpClient(OWN, {
      fetch: failingFetch({
        errorMessage: serverMessage(deployment, refusal.error),
        errorData: refusal.errorData,
      }),
      logger: false,
    })
    const error = await thrownBy(client.mutation(api.write.publish, args))
    expect(error).toBeInstanceOf(ConvexError)
    expect((error as Error).message).toMatch(
      /^\[Request ID: 6a1f0c9e2b7d4e3a\] Server Error/
    )
    expect(writeWords(error)).toBe(
      `${imageSourceRefusal(outside)} Nothing was published.`
    )
  }
)

test.each(DEPLOYMENTS)(
  'publish: a failure that is not a refusal gets no refusal words and no client error text, on a %s deployment',
  async (deployment) => {
    const { args } = await publishRefusal()
    const client = reactClient({
      errorMessage: serverMessage(
        deployment,
        new Error('Database connection lost')
      ),
    })
    try {
      const error = await thrownBy(client.mutation(api.write.publish, args))
      expect(error).not.toBeInstanceOf(ConvexError)
      expect((error as Error).message).toContain('[Request ID:')
      // No refusal: the sheet shows its own plain line (usePublish
      // `plainError`), never the client's error text.
      expect(refusalCode(error)).toBeNull()
      expect(writeWords(error)).toBeNull()
    } finally {
      await client.close()
    }
  }
)

/**
 * Refusals `write.publish` makes on what is stored, which the Publish sheet
 * checks on what it has: they differ after an edit on another device.
 */
const SERVER_REFUSALS = [
  {
    name: 'a stored body with no text',
    code: 'body-empty',
    words: 'Write something first. Nothing was published.',
    change: {
      article: { content: { type: 'doc', content: [{ type: 'paragraph' }] } },
    },
  },
  {
    name: 'a stored title that is too short',
    code: 'title-required',
    words: 'Add a title of at least 3 characters. Nothing was published.',
    change: { article: { title: 'Hi' } },
  },
  {
    name: 'no author username',
    code: 'username-required',
    words: 'Choose your link, then publish. Nothing was published.',
    change: { article: { authorUsername: ' ' } },
  },
] as const

test.each(SERVER_REFUSALS)(
  'publish: $name, refused on the server only, shows its own words on a production deployment',
  async ({ code, words, change }) => {
    const { t, writer, authorId } = await setup()
    const { id } = await saveDraft(writer, authorId, {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Words to read.' }],
        },
      ],
    })
    const updatedAt = await t.run(async (ctx) => {
      await ctx.db.patch(id, change.article)
      return (await ctx.db.get(id))!.updatedAt
    })
    const args = publishArgs(id, updatedAt, authorId)
    // A ConvexError, so the refusal travels as data.
    const refusal = await refusedBy(writer.mutation(api.write.publish, args))
    expect(refusal.error.data).toMatchObject({ code })
    const client = reactClient({
      errorMessage: serverMessage('production', refusal.error),
      errorData: refusal.errorData,
    })
    try {
      const error = await thrownBy(client.mutation(api.write.publish, args))
      expect((error as Error).message).not.toContain(code)
      expect(writeWords(error)).toBe(words)
    } finally {
      await client.close()
    }
  }
)

test('avatar save: the profile update takes no photo, so a pasted address never reaches storage', async () => {
  const { writer } = await setup()
  await expect(
    writer.mutation(api.users.updateProfile, {
      avatar: 'https://outside-host.example/photos/me.png',
    } as never)
  ).rejects.toThrow(/extra field|validator/i)
})

const photoFile = () =>
  new File([new Uint8Array([137, 80, 78, 71])], 'photo.png', {
    type: 'image/png',
  })

test.each(DEPLOYMENTS)(
  'photo and image uploads: a refusal reads alone and any other failure reads plainly, on a %s deployment',
  async (deployment) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // The refusal an upload may meet, as a server function sends it.
    const refusal = await refusedBy(
      Promise.reject(new ConvexError(AVATAR_SOURCE_REFUSAL))
    )
    const refusing = reactClient({
      errorMessage: serverMessage(deployment, refusal.error),
      errorData: refusal.errorData,
    })
    const failing = reactClient({
      errorMessage: serverMessage(deployment, new Error('Not authenticated')),
    })
    try {
      // The upload starts with the `uploadIngress:issueTicket` action.
      expect(await uploadAvatarFile(photoFile(), refusing)).toEqual({
        success: false,
        error: AVATAR_SOURCE_REFUSAL,
      })
      expect(await uploadFile(photoFile(), refusing, 'article_image')).toEqual({
        success: false,
        error: AVATAR_SOURCE_REFUSAL,
      })
      expect(await uploadAvatarFile(photoFile(), failing)).toEqual({
        success: false,
        error: 'The upload failed. Try again.',
      })
      expect(await uploadFile(photoFile(), failing, 'article_image')).toEqual({
        success: false,
        error: 'The upload failed. Try again.',
      })
    } finally {
      await refusing.close()
      await failing.close()
    }
  }
)

test('a publish message shows in one place, the Publish sheet, and the publish path adds no toast', () => {
  const root = join(__dirname, '../..')
  const sheet = readFileSync(
    join(root, 'components/write/sheets/PublishSheet.tsx'),
    'utf8'
  )
  expect(sheet.match(/\{publish\.failure\}/g)).toHaveLength(1)
  const hook = readFileSync(join(root, 'hooks/write/usePublish.ts'), 'utf8')
  for (const [file, source] of [
    ['PublishSheet', sheet],
    ['usePublish', hook],
  ]) {
    expect(source, file).not.toMatch(/\btoast\b|from 'sonner'/)
  }
  // A failure that is not a refusal: the plain line, never the error's text.
  const plain = hook.slice(
    hook.indexOf('function plainError('),
    hook.indexOf('const OFFLINE_WORDS')
  )
  expect(plain).toContain('publishRefusalWords(refusalCode(error))')
  expect(plain).toContain(
    "'Publishing did not work. Nothing was published. Try again.'"
  )
})

test('the upload, picture and publish paths never show an error message of their own', () => {
  const root = join(__dirname, '../..')
  for (const file of [
    'hooks/write/useBodyImageUpload.ts',
    'hooks/write/usePublish.ts',
    'components/write/editor/EditorNotices.tsx',
    'components/write/sheets/PublishSheet.tsx',
    'hooks/profile/useAvatarEditor.ts',
    'lib/upload.ts',
  ]) {
    const source = readFileSync(join(root, file), 'utf8')
    expect(source, file).not.toMatch(/\b(e|err|error|caught)\.message\b/)
  }
})

test('convexErrorMessage reads string data and a data message, and nothing else', () => {
  expect(convexErrorMessage(new ConvexError('  Refused.  '))).toBe('Refused.')
  expect(convexErrorMessage(new ConvexError({ message: 'Refused.' }))).toBe(
    'Refused.'
  )
  expect(convexErrorMessage(new ConvexError({ code: 'X' }))).toBeNull()
  expect(convexErrorMessage(new ConvexError(''))).toBeNull()
  expect(convexErrorMessage(new Error('[CONVEX M(x:y)] Server Error'))).toBe(
    null
  )
  expect(convexErrorMessage('Refused.')).toBeNull()
})
