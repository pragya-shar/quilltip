/// <reference types="vite/client" />
/**
 * A permanent copy cannot be taken back, so only an explicit request makes
 * one.
 *
 * What the static part checks (`./sourceScan.ts`, comments blanked):
 * - Every place in `convex/` where the word `arweave` stands on its own in
 *   code or in a string: `internal.arweave.x`, `api.arweave.x`, a destructured
 *   `{ arweave: ... }`, a name string or template string `arweave:x`, an
 *   import or re-export from `./arweave`, and an import of
 *   `lib/arweave/client`. Each is listed with the declaration that holds it.
 * - Every place that names a holder that is not public: an internal function
 *   by `internal.module.name` or `'module:name'`, and a helper by its name in
 *   its own file or in a file that imports from its module (a static or
 *   dynamic import, with or without a file extension); followed until only
 *   public holders remain. The only public holder is `write.publish`.
 * - Only `convex/arweave.ts` imports the upload client.
 * - Every place in `convex/` that names `permanentCopy`, with its function:
 *   only the argument and the gate of `write.publish`. So no other function
 *   sends the request for a writer (an action that calls `write.publish`
 *   with `permanentCopy: true` adds a place).
 * - Every `db.insert`, `db.patch` or `db.replace` in `convex/` that sets
 *   `published` to anything but `false`, with its holder, followed the same
 *   way: only `write.publish` publishes an article.
 * - Every place in `convex/` that sets the key `published` to anything but
 *   `false`: an object entry (also in an object kept in a variable), a
 *   shorthand entry, an assignment `x.published =` or `x['published'] =`,
 *   and a spread of a named object that sets it. Each is listed with its
 *   function; a new one fails the list.
 * Each spelling it must see is proven below on a changed copy of the sources.
 *
 * What it cannot see: a module, function or key name built at run time
 * (joined strings, a computed key on `internal` or on an object), a helper
 * reached through another name (assigned to a variable and passed on), a
 * spread of an object that comes from elsewhere (a function's result or an
 * argument), code outside `convex/`, and a function in `lib/` that `convex/`
 * imports under another name and that uploads or publishes. The behaviour
 * cases cover the public publish paths, with storage on: no upload without
 * `permanentCopy: true`.
 */
import { getFunctionName } from 'convex/server'
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { publishDraft } from './publishDraft'
import { CREATE_PUBLISHED_REFUSAL } from '../../convex/articles'
import {
  convexFiles,
  keyWrites,
  matches,
  places,
  publicHolders,
  publishedWrites,
  reach,
  withoutComments,
  type Reach,
  type Sources,
} from './sourceScan'

// No network: an upload would only be recorded, and none is expected to run.
const uploads = vi.hoisted(() => [] as unknown[])
vi.mock('../../lib/arweave/client', () => ({
  parseWalletKey: () => ({}),
  uploadArticle: async (upload: unknown) => {
    uploads.push(upload)
    return { success: false, error: 'uploads are not allowed in this test' }
  },
  getTransactionStatus: async () => ({ confirmed: false, confirmations: 0 }),
}))

const modules = import.meta.glob('../../convex/**/*.ts')
const sources = convexFiles(
  import.meta.glob('../../convex/**/*.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
)

/** The word `arweave` on its own, with the text around it that names it. */
const ARWEAVE = /[\w.$'"`/:{}-]*\barweave\b[\w.$'"`/:-]*/

const uploaders = (files: Sources) => publicHolders(reach(files, ARWEAVE))

test('every place in convex/ that names the arweave module, and every function that reaches one, is listed', () => {
  const entry = (file: string, holder: string, kind: string, via: string) => ({
    file,
    holder,
    kind,
    via,
  })
  expect(reach(sources, ARWEAVE)).toEqual([
    // The upload: its client, its body builder, its URL, and its record.
    entry(
      'arweave.ts',
      'uploadArticleToArweave',
      'internalAction',
      "'../lib/arweave/articleUpload'"
    ),
    entry(
      'arweave.ts',
      'uploadArticleToArweave',
      'internalAction',
      "'../lib/arweave/client'"
    ),
    entry(
      'arweave.ts',
      'uploadArticleToArweave',
      'internalAction',
      '`https://arweave.net/$'
    ),
    entry(
      'arweave.ts',
      'uploadArticleToArweave',
      'internalAction',
      'internal.arweaveHelpers.recordArweaveUpload'
    ),
    // The verification retries itself while the upload is unconfirmed.
    entry(
      'arweave.ts',
      'verifyArweaveUpload',
      'internalAction',
      "'../lib/arweave/client'"
    ),
    entry(
      'arweave.ts',
      'verifyArweaveUpload',
      'internalAction',
      'internal.arweave.verifyArweaveUpload'
    ),
    // A recorded upload schedules its verification; it uploads nothing.
    entry(
      'arweaveHelpers.ts',
      'recordArweaveUpload',
      'internalMutation',
      'internal.arweave.verifyArweaveUpload'
    ),
    // Publishing, only with `permanentCopy: true` (tested below).
    entry(
      'write.ts',
      'publish',
      'mutation',
      'internal.arweave.uploadArticleToArweave'
    ),
  ])
})

test('the only public function that can reach the upload is write.publish', () => {
  expect(uploaders(sources)).toEqual(['write.ts publish'])
})

test('only convex/arweave.ts imports the upload client', () => {
  const importers = Object.entries(sources)
    .filter(([, source]) =>
      /lib\/arweave\/client/.test(withoutComments(source))
    )
    .map(([file]) => file)
  expect(importers).toEqual(['arweave.ts'])
})

/** A public mutation in a new file of `convex/`, with `body` as its handler. */
const probeFile = (body: string, head = '') => `${head}
import { internal } from './_generated/api'
import { mutation, action } from './_generated/server'

export const again = mutation({
  args: {},
  handler: async (ctx) => {
${body}
  },
})
`

/** The scheduler call of `publish` moved into a helper that `articles.ts` imports. */
function movedIntoHelper(files: Sources, from: string): Sources {
  const call =
    /ctx\.scheduler\.runAfter\(0, internal\.arweave\.uploadArticleToArweave, \{\s*articleId: article\._id,\s*\}\)/
  expect(files['write.ts']).toMatch(call)
  return {
    ...files,
    'write.ts': `${files['write.ts']!.replace(call, 'scheduleCopy(ctx, article._id)')}
export async function scheduleCopy(ctx: MutationCtx, articleId: Id<'articles'>) {
  await ctx.scheduler.runAfter(0, internal.arweave.uploadArticleToArweave, { articleId })
}
`,
    'articles.ts': `import { scheduleCopy } from '${from}'
${files['articles.ts']}
export const again = mutation({
  args: { id: v.id('articles') },
  handler: async (ctx, args) => {
    await scheduleCopy(ctx, args.id)
  },
})
`,
  }
}

const spellings: [string, (files: Sources) => Sources, string[]][] = [
  [
    'a destructured alias',
    (files) => ({
      ...files,
      'probe.ts': probeFile(`    const { arweave: copier } = internal
    await ctx.scheduler.runAfter(0, copier.uploadArticleToArweave, {} as never)`),
    }),
    ['probe.ts again', 'write.ts publish'],
  ],
  [
    'a template-string name',
    (files) => ({
      ...files,
      'probe.ts': probeFile(
        `    await ctx.scheduler.runAfter(0, makeFunctionReference<'action'>(\`arweave:uploadArticleToArweave\`), {} as never)`,
        "import { makeFunctionReference } from 'convex/server'"
      ),
    }),
    ['probe.ts again', 'write.ts publish'],
  ],
  [
    'a re-export from another module',
    (files) => ({
      ...files,
      'copyAgain.ts': `export { uploadArticleToArweave as uploadAgain } from './arweave'\n`,
      'probe.ts': probeFile(
        '    await ctx.scheduler.runAfter(0, internal.copyAgain.uploadAgain, {} as never)'
      ),
    }),
    ['copyAgain.ts (module)', 'write.ts publish'],
  ],
  ...(['./write', './write.js'] as const).map(
    (from): [string, (files: Sources) => Sources, string[]] => [
      `a reference moved into a helper below publish, imported from '${from}'`,
      (files) => movedIntoHelper(files, from),
      ['articles.ts (module)', 'articles.ts again', 'write.ts publish'],
    ]
  ),
  [
    'a direct import of the upload client',
    (files) => ({
      ...files,
      'probe.ts': probeFile(
        "    const { uploadArticle } = await import('../lib/arweave/client')\n    void uploadArticle"
      ),
    }),
    ['probe.ts again', 'write.ts publish'],
  ],
]

test.each(spellings)(
  'the guard sees %s, and names its public holder',
  (_, change, holders) => {
    const changed = change(sources)
    expect(reach(changed, ARWEAVE)).not.toEqual(reach(sources, ARWEAVE))
    expect(uploaders(changed)).toEqual(holders)
  }
)

test('the only place in convex/ that writes a published article is write.publish', () => {
  expect(reach(sources, publishedWrites)).toEqual([
    {
      file: 'write.ts',
      holder: 'publish',
      kind: 'mutation',
      via: 'published: true',
    },
  ])
})

test('the published-write list sees a create that may publish', () => {
  const draftOnly = /^(\s*)published: false,$/m
  expect(sources['articles.ts']).toMatch(draftOnly)
  const changed = {
    ...sources,
    'articles.ts': sources['articles.ts']!.replace(
      draftOnly,
      '$1published: args.published || false,'
    ),
  }
  expect(publicHolders(reach(changed, publishedWrites))).toEqual([
    'articles.ts createArticle',
    'write.ts publish',
  ])
})

const at = (
  file: string,
  holder: string,
  kind: string,
  via: string
): Reach => ({
  file,
  holder,
  kind,
  via,
})

const publishedKeys = (files: Sources) => places(files, keyWrites('published'))

test('every place in convex/ that sets the key published to anything but false is listed', () => {
  expect(publishedKeys(sources)).toEqual([
    // Counts and answers that report the state; they write no article.
    at(
      'articleImageHosts.ts',
      'countImageHosts',
      'internalAction',
      '{ published }'
    ),
    at(
      'articleImageHosts.ts',
      'imageHostPage',
      'internalQuery',
      '{ published }'
    ),
    at(
      'articles.ts',
      'getCreatorRecentWork',
      'query',
      'published: article.published'
    ),
    at(
      'betaMetrics.ts',
      'getUsageMetrics',
      'internalAction',
      "published: count('articles.published')"
    ),
    at(
      'chain/articles.ts',
      'getRegistration',
      'query',
      'published: article.published'
    ),
    // The desk row copies the article's own state.
    at(
      'lib/write/deskRow.ts',
      'deskFieldsOf',
      'function',
      'published: article.published === true'
    ),
    at(
      'nftsV2.ts',
      'loadMintContext',
      'internalQuery',
      'published: article.published'
    ),
    ...Array.from({ length: 5 }, () =>
      at('publishing.ts', 'registrationOf', 'function', '{ published }')
    ),
    at('write.ts', 'desk', 'query', '{ published }'),
    at('write.ts', 'desk', 'query', 'published: []'),
    at('write.ts', 'desk', 'query', 'published: published.map((a) => ({'),
    // A filter of published rows, read only.
    at('write.ts', 'deskPublished', 'query', 'published: true'),
    // The one place that publishes.
    at('write.ts', 'publish', 'mutation', 'published: true'),
  ])
})

/** `articles.ts` with a new public mutation whose handler is `body`. */
const withMutation = (files: Sources, body: string): Sources => ({
  ...files,
  'articles.ts': `${files['articles.ts']}
export const again = mutation({
  args: { id: v.id('articles') },
  handler: async (ctx, args) => {
${body}
  },
})
`,
})

test.each([
  [
    'an object kept in a variable',
    `    const forced = { published: true, publishedAt: Date.now() }
    await ctx.db.patch(args.id, forced)`,
    ['published: true'],
  ],
  [
    'an assignment',
    `    const forced: Record<string, unknown> = {}
    forced.published = true
    await ctx.db.patch(args.id, forced)`,
    ['forced.published ='],
  ],
  [
    'an assignment through a cast',
    `    const updates = { title: 'Words' }
    ;(updates as Record<string, unknown>).published = true
    await ctx.db.patch(args.id, { ...updates })`,
    ['.published ='],
  ],
  [
    'an assignment by a quoted key',
    `    const forced: Record<string, unknown> = {}
    forced['published'] = true
    await ctx.db.patch(args.id, forced)`,
    ["forced['published'] ="],
  ],
  [
    'a shorthand entry',
    `    const published = true
    await ctx.db.patch(args.id, { published })`,
    ['{ published }'],
  ],
  [
    'a spread of a named object that sets it',
    `    const state = { published: !!args.id }
    await ctx.db.patch(args.id, { ...state, updatedAt: Date.now() })`,
    ['...state', 'published: !!args.id'],
  ],
])('the published-key list sees %s', (_, body, vias) => {
  const before = publishedKeys(sources)
  const after = publishedKeys(withMutation(sources, body))
  const added = after.filter(
    (place) =>
      !before.some((old) => JSON.stringify(old) === JSON.stringify(place))
  )
  expect(added).toEqual(
    vias.map((via) => at('articles.ts', 'again', 'mutation', via))
  )
})

const permanentCopies = (files: Sources) =>
  places(files, matches(/[\w.]*\bpermanentCopy\b[^,\n]*/))

test('only the argument and the gate of write.publish name permanentCopy', () => {
  expect(permanentCopies(sources)).toEqual([
    at('write.ts', 'publish', 'mutation', 'args.permanentCopy === true &&'),
    at(
      'write.ts',
      'publish',
      'mutation',
      'permanentCopy: v.optional(v.boolean())'
    ),
  ])
})

test('the permanentCopy list sees a public action that sends the request', () => {
  const changed = {
    ...sources,
    'probeAction.ts': `import { api } from './_generated/api'
import { action } from './_generated/server'
import { v } from 'convex/values'

export const again = action({
  args: { id: v.id('articles'), baseUpdatedAt: v.number() },
  handler: async (ctx, args) => {
    await ctx.runMutation(api.write.publish, {
      id: args.id,
      baseUpdatedAt: args.baseUpdatedAt,
      shown: { cover: null, tags: [] },
      permanentCopy: true,
    })
  },
})
`,
  }
  expect(permanentCopies(changed)).toEqual([
    at('probeAction.ts', 'again', 'action', 'permanentCopy: true'),
    ...permanentCopies(sources),
  ])
})

test('a comment that names the module is not a reference', () => {
  const changed = {
    ...sources,
    'probe.ts': probeFile(
      '    // internal.arweave.uploadArticleToArweave\n    /* arweave:x */'
    ),
  }
  expect(reach(changed, ARWEAVE)).toEqual(reach(sources, ARWEAVE))
})

const content = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Words.' }] }],
}

async function setup() {
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'guard@example.test',
      username: 'guard-writer',
      name: 'Guard Writer',
      stellarAddress: 'G' + 'A'.repeat(55),
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const raw = testReader(t, authorId)
  const mutate = raw.mutation as (
    fn: unknown,
    args: unknown
  ) => Promise<unknown>
  const author = {
    ...raw,
    mutation: ((fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never)
      return mutate(
        fn,
        name === 'write:saveDraft' || name === 'write:publish'
          ? { forAccount: authorId, ...args }
          : args
      )
    }) as typeof raw.mutation,
  }
  const scheduledArweaveJobs = () =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (job) => job.name.includes('arweave')
      )
    )
  const statuses = () =>
    t.run(async (ctx) =>
      (await ctx.db.query('articles').collect()).map(
        (a) => a.arweaveStatus ?? null
      )
    )
  return { t, author, scheduledArweaveJobs, statuses }
}

// Storage on, as a deployment that stores articles permanently.
beforeEach(() => {
  uploads.length = 0
  vi.useFakeTimers()
  vi.stubEnv('ARWEAVE_ENABLED', 'true')
  vi.stubEnv('ARWEAVE_WALLET_KEY', '{"kty":"placeholder"}')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

test.each([
  ['write.publish without permanentCopy', {}],
  ['write.publish with permanentCopy false', { permanentCopy: false }],
])('with storage on, %s schedules no upload', async (_, options) => {
  const { author, scheduledArweaveJobs, statuses } = await setup()
  const { id } = await author.mutation(api.write.saveDraft, {
    title: 'Guarded words',
    content,
  })
  await publishDraft(author, id, options)

  expect(await scheduledArweaveJobs()).toEqual([])
  expect(await statuses()).toEqual([null])
  expect(uploads).toEqual([])
})

test('with storage on, a failed copy is not retried without permanentCopy', async () => {
  const { t, author, scheduledArweaveJobs, statuses } = await setup()
  const { id } = await author.mutation(api.write.saveDraft, {
    title: 'Guarded words',
    content,
  })
  await t.run((ctx) => ctx.db.patch(id, { arweaveStatus: 'failed' }))
  await publishDraft(author, id)

  expect(await scheduledArweaveJobs()).toEqual([])
  expect(await statuses()).toEqual(['failed'])
})

test('with storage on, articles.createArticle refuses published: true in fixed words and stores and schedules nothing', async () => {
  const { t, author } = await setup()
  await expect(
    author.mutation(api.articles.createArticle, {
      title: 'Guarded words',
      content,
      tags: ['Stories'],
      published: true,
    })
  ).rejects.toMatchObject({ data: CREATE_PUBLISHED_REFUSAL })
  expect(CREATE_PUBLISHED_REFUSAL).toBe(
    'Cannot publish: save the article as a draft, then publish it.'
  )
  expect(
    await t.run(async (ctx) => ({
      articles: await ctx.db.query('articles').collect(),
      desk: await ctx.db.query('deskRows').collect(),
      tagLinks: await ctx.db.query('articleTagLinks').collect(),
      room: await ctx.db.query('readingRoomArticles').collect(),
      scheduled: await ctx.db.system.query('_scheduled_functions').collect(),
    }))
  ).toEqual({ articles: [], desk: [], tagLinks: [], room: [], scheduled: [] })
  expect(uploads).toEqual([])
})

test.each(['pending', 'uploaded', 'verified'])(
  'with storage on, write.publish with permanentCopy true on a %s copy schedules nothing and keeps the status',
  async (status) => {
    const { t, author, scheduledArweaveJobs, statuses } = await setup()
    const { id } = await author.mutation(api.write.saveDraft, {
      title: 'Guarded words',
      content,
    })
    await t.run((ctx) => ctx.db.patch(id, { arweaveStatus: status }))
    await publishDraft(author, id, { permanentCopy: true })

    expect((await t.run((ctx) => ctx.db.get(id)))?.published).toBe(true)
    expect(await scheduledArweaveJobs()).toEqual([])
    expect(await statuses()).toEqual([status])
    expect(uploads).toEqual([])
  }
)

test('with storage on, write.publish with permanentCopy true schedules one upload', async () => {
  const { author, scheduledArweaveJobs, statuses } = await setup()
  const { id } = await author.mutation(api.write.saveDraft, {
    title: 'Guarded words',
    content,
  })
  await publishDraft(author, id, { permanentCopy: true })

  const jobs = await scheduledArweaveJobs()
  expect(jobs).toHaveLength(1)
  expect(jobs[0]?.name).toContain('uploadArticleToArweave')
  expect(jobs[0]?.args).toEqual([{ articleId: id }])
  expect(await statuses()).toEqual(['pending'])
  // The scheduled upload never ran.
  expect(uploads).toEqual([])
})

// A copy names the account as the author, and cannot be changed. A credit says
// that somebody else wrote the text.
const CREDITS = [
  ['a sample', { kind: 'sample' as const }],
  [
    'a Library text',
    {
      kind: 'library' as const,
      author: 'Some Writer',
      work: 'Guarded words',
      book: 'A Book',
      year: 1901,
      shortened: false,
      sourceName: 'Project Gutenberg',
      sourceUrl: 'https://www.gutenberg.org/ebooks/1',
    },
  ],
] as const

test.each(CREDITS)(
  'with storage on, publishing %s with permanentCopy true publishes it and schedules no upload',
  async (_, credit) => {
    const { t, author, scheduledArweaveJobs, statuses } = await setup()
    const { id } = await author.mutation(api.write.saveDraft, {
      title: 'Guarded words',
      content,
    })
    await t.run((ctx) =>
      ctx.db.insert('articleCredits', { ...credit, articleId: id })
    )
    await publishDraft(author, id, { permanentCopy: true })

    expect((await t.run((ctx) => ctx.db.get(id)))?.published).toBe(true)
    expect(await scheduledArweaveJobs()).toEqual([])
    expect(await statuses()).toEqual([null])
  }
)
