// The account, as the write suite's fixture plays it: drafts, users,
// handles, uploads and publishing, behaving as convex/articles.ts,
// handles.ts and users.ts do today (saveDraft clears a field it is not
// given; a published article is locked). State is kept per run, so tests
// in parallel do not see each other; two browser contexts on one run are
// two devices on one account. Controls: delay and fail by function name.

import {
  articleId as chainArticleId,
  articleRef,
} from '../../../lib/stellar/v2/ids.ts'
import { bytesToHex } from '../../../convex/lib/chain/ids.ts'
import { FIXTURE_CORE, PASSPHRASE, WRITER } from './fake-stellar.ts'

const LOCKED = "Published articles can't be changed."

let counter = 0
/** An id shaped like the account's (lower-case letters and digits). */
export function newId(prefix = 'k') {
  counter += 1
  const tail = (Date.now().toString(36) + counter.toString(36)).padStart(
    12,
    '0'
  )
  return `${prefix}${'7'.repeat(31 - tail.length)}${tail}`.slice(0, 32)
}

class AccountError extends Error {
  constructor(message, data) {
    super(message)
    this.data = data
  }
}

function makeState() {
  return {
    clock: 0,
    users: new Map([
      [
        'u1',
        { _id: 'u1', name: 'Kim Moreau', username: 'kim', verified: true },
      ],
      [
        'u2',
        { _id: 'u2', name: 'Ama Mensah', username: 'ama', verified: true },
      ],
      // A new writer: a generated handle and no name.
      [
        'u3',
        {
          _id: 'u3',
          name: '',
          username: 'q0123456789abcdef012',
          verified: true,
        },
      ],
      // A writer with no verified receiving address.
      [
        'u4',
        { _id: 'u4', name: 'Theo Marsh', username: 'theo', verified: false },
      ],
    ]),
    articles: new Map(),
    delays: new Map(),
    fails: new Map(),
    calls: [],
    permanentStorage: false,
    uploads: new Map(),
    chainV2: true,
    /** Per article: { registration: { status } | null, submissions: [] } */
    chain: new Map(),
  }
}

const runs = new Map()
export function stateOf(run) {
  if (!runs.has(run)) runs.set(run, makeState())
  return runs.get(run)
}
export function reset(run) {
  runs.set(run, makeState())
}

/** The account's clock: real time, never repeating a value. */
const now = (s) => (s.clock = Math.max(Date.now(), s.clock + 1))

function needUser(s, user) {
  if (!user || !s.users.has(user)) throw new AccountError('Not authenticated')
  return s.users.get(user)
}

const ID = /^[a-z0-9]{1,64}$/
function articleArg(id) {
  if (typeof id !== 'string' || !ID.test(id) || id.length < 20)
    throw new AccountError(
      'ArgumentValidationError: Value does not match validator.'
    )
  return id
}

function slugify(title) {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'untitled'
  )
}

const hasText = (node) =>
  !!node &&
  typeof node === 'object' &&
  ((node.type === 'text' &&
    typeof node.text === 'string' &&
    node.text.trim()) ||
    (Array.isArray(node.content) && node.content.some(hasText)))

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9_]*$/
const RESERVED = new Set([
  'write',
  'shelf',
  'you',
  'search',
  'pocket',
  'lines',
  'signin',
  'admin',
  'quilltip',
])
function handleError(handle) {
  if (handle.length < 3 || handle.length > 30) return 'Use 3 to 30 characters.'
  if (!HANDLE.test(handle))
    return 'Use letters, numbers and underscores only, starting with a letter or number.'
  if (RESERVED.has(handle.toLowerCase())) return 'That handle is reserved.'
  return null
}

const queries = {
  'users:getCurrentUser': (s, user) => {
    if (!user) return null
    const u = s.users.get(user)
    return u ? { _id: u._id, name: u.name, username: u.username } : null
  },
  'articles:getUserDrafts': (s, user) => {
    if (!user) return []
    return [...s.articles.values()]
      .filter((a) => a.authorId === user && !a.published)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  },
  'articles:getCreatorRecentWork': (s, user, { limit = 8 }) => {
    if (!user) return []
    return [...s.articles.values()]
      .filter((a) => a.authorId === user)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.min(Math.max(limit, 1), 20))
      .map((a) => ({
        _id: a._id,
        title: a.title,
        excerpt: a.excerpt,
        published: a.published,
        updatedAt: a.updatedAt,
        slug: a.slug,
        authorUsername: a.authorUsername,
      }))
  },
  'articles:getArticleById': (s, user, { id }) => {
    const a = s.articles.get(articleArg(id))
    if (!a) return null
    const isAuthor = a.authorId === user
    if (!a.published && !isAuthor) return null
    const { writerNotes, ...rest } = a
    return isAuthor ? { ...rest, writerNotes } : rest
  },
  'permanentStorage:isEnabled': (s) => s.permanentStorage,
  'walletLink:getMyWalletLink': (s, user) => {
    const u = user && s.users.get(user)
    if (!u) return null
    return u.verified
      ? { state: 'verified', address: WRITER.publicKey() }
      : null
  },
  'handles:checkHandle': (s, user, { handle }) => {
    const u = needUser(s, user)
    const h = handle.trim()
    if (h === u.username) return { status: 'current' }
    const message = handleError(h)
    if (message) return { status: 'invalid', message }
    const taken = [...s.users.values()].some(
      (o) => o._id !== u._id && o.username.toLowerCase() === h.toLowerCase()
    )
    return { status: taken ? 'taken' : 'available' }
  },
  'chain/articles:getRegistration': (s, user, { articleId }) => {
    const a = s.articles.get(articleId)
    if (!a || a.authorId !== user) return null
    const c = s.chain.get(articleId)
    const last = c?.submissions.at(-1) ?? null
    return {
      v2Enabled: s.chainV2,
      network: 'testnet',
      published: a.published,
      registration: c?.registration ?? null,
      submission: last
        ? { id: last.id, status: last.status, needsReview: false }
        : null,
    }
  },
}

const mutations = {
  'articles:saveDraft': (s, user, args) => {
    needUser(s, user)
    const title = args.title
    if (!title || !title.trim()) throw new AccountError('Title is required')
    if (title.length > 200)
      throw new AccountError('Title must be 200 characters or less')
    if (args.id) {
      const a = s.articles.get(articleArg(args.id))
      if (!a) throw new AccountError('Draft not found')
      if (a.authorId !== user) throw new AccountError('Not authorized')
      if (a.published) throw new AccountError(LOCKED, LOCKED)
      Object.assign(a, {
        title,
        content: args.content,
        excerpt: args.excerpt,
        coverImage: args.coverImage,
        tags: args.tags,
        writerNotes: args.writerNotes,
        updatedAt: now(s),
        slug: slugify(title),
      })
      return a._id
    }
    const u = s.users.get(user)
    const id = newId()
    const at = now(s)
    s.articles.set(id, {
      _id: id,
      _creationTime: at,
      slug: slugify(title),
      title,
      content: args.content,
      excerpt: args.excerpt,
      coverImage: args.coverImage,
      writerNotes: args.writerNotes,
      tags: args.tags ?? [],
      published: false,
      authorId: user,
      authorUsername: u.username,
      authorName: u.name,
      createdAt: at,
      updatedAt: at,
    })
    return id
  },
  'articles:deleteArticle': (s, user, { id }) => {
    needUser(s, user)
    const a = s.articles.get(articleArg(id))
    if (!a) throw new AccountError('Article not found')
    if (a.authorId !== user) throw new AccountError('Not authorized')
    if (a.published)
      throw new AccountError(
        'Published articles cannot be deleted from Quilltip'
      )
    s.articles.delete(id)
    return { success: true }
  },
  'articles:publishArticle': (s, user, { id }) => {
    const u = needUser(s, user)
    const a = s.articles.get(articleArg(id))
    if (!a) throw new AccountError('Article not found')
    if (a.authorId !== user) throw new AccountError('Not authorized')
    if (a.published) throw new AccountError('Already published')
    if (!u.verified)
      throw new AccountError('Set up a receiving wallet before publishing')
    const t = a.title.trim()
    if (!t || t.toLowerCase() === 'untitled')
      throw new AccountError(
        'Cannot publish: add a real title (not "Untitled")'
      )
    if (!hasText(a.content))
      throw new AccountError('Cannot publish: article body is empty')
    a.published = true
    a.publishedAt = now(s)
    a.updatedAt = a.publishedAt
    a.authorUsername = u.username
    if (s.permanentStorage) a.arweaveStatus = 'pending'
    return {
      id: a._id,
      slug: a.slug,
      contentHash: 'fixture',
      contentVersion: 1,
    }
  },
  'users:updateProfile': (s, user, { name }) => {
    const u = needUser(s, user)
    if (name !== undefined) {
      const n = name.trim()
      if (!n) throw new AccountError('Add your name.', 'Add your name.')
      if (n.length > 50)
        throw new AccountError(
          'Use 50 characters or fewer.',
          'Use 50 characters or fewer.'
        )
      u.name = n
    }
    return { _id: u._id, name: u.name, username: u.username }
  },
  'handles:changeHandle': (s, user, { handle }) => {
    const u = needUser(s, user)
    const h = handle.trim()
    if (h === u.username) return { username: h }
    const message = handleError(h)
    if (message) throw new AccountError(message, message)
    if (
      [...s.users.values()].some(
        (o) => o._id !== u._id && o.username.toLowerCase() === h.toLowerCase()
      )
    )
      throw new AccountError('That handle is taken.', 'That handle is taken.')
    u.username = h
    for (const a of s.articles.values())
      if (a.authorId === u._id) a.authorUsername = h
    return { username: h }
  },
  'chain/articles:prepareRegistration': (s, user, { articleId, requestId }) => {
    const u = needUser(s, user)
    const fail = (code, message) => {
      throw new AccountError(message, { code, message })
    }
    if (!s.chainV2)
      fail('CHAIN_V2_DISABLED', 'Tips on Stellar are not enabled.')
    const a = s.articles.get(articleArg(articleId))
    if (!a) fail('NOT_FOUND', 'Article not found.')
    if (a.authorId !== user)
      fail('NOT_AUTHOR', 'Only the author can change this article.')
    if (!a.published) fail('NOT_PUBLISHED', 'Publish the article first.')
    if (!u.verified) fail('NO_WALLET', 'Connect a receiving wallet first.')
    const c = s.chain.get(articleId) ?? { registration: null, submissions: [] }
    s.chain.set(articleId, c)
    if (c.registration?.status === 'REGISTERED')
      fail('ALREADY_REGISTERED', 'Tips are already enabled for this article.')
    const prior = c.submissions.find((x) => x.requestId === requestId)
    const open = c.submissions.find((x) =>
      ['PREPARED', 'SUBMITTED'].includes(x.status)
    )
    if (!prior && open)
      fail('SUBMISSION_OPEN', 'A request for this article is still open.')
    const ref = articleRef(articleId)
    const submission = prior ?? {
      id: newId('c'),
      requestId,
      status: 'PREPARED',
      prepared: {
        kind: 'register',
        contractId: FIXTURE_CORE,
        networkPassphrase: PASSPHRASE,
        maxTime: Math.floor(Date.now() / 1000) + 300,
        signer: WRITER.publicKey(),
        articleKey: bytesToHex(chainArticleId(WRITER.publicKey(), ref)),
        articleRef: bytesToHex(ref),
        author: WRITER.publicKey(),
        contentHash: 'ab'.repeat(32),
        arweaveId: null,
        splits: [],
        newAuthor: null,
        liveUntilLedger: null,
      },
    }
    if (!prior) c.submissions.push(submission)
    return {
      ...submission.prepared,
      submissionId: submission.id,
      existing: !!prior,
    }
  },
  'chain/submissions:recordSubmitted': (s, user, { submissionId, txHash }) => {
    needUser(s, user)
    for (const [articleId, c] of s.chain) {
      const sub = c.submissions.find((x) => x.id === submissionId)
      if (!sub) continue
      sub.status = 'SUBMITTED'
      sub.txHash = txHash
      // The indexer confirms it from the network a moment later.
      setTimeout(() => {
        sub.status = 'CONFIRMED'
        c.registration = {
          status: 'REGISTERED',
          articleKey: sub.prepared.articleKey,
        }
        void articleId
      }, s.confirmAfterMs ?? 1500)
      return null
    }
    return null
  },
  'chain/submissions:recordSendFailed': (s, user, { submissionId, reason }) => {
    needUser(s, user)
    for (const c of s.chain.values()) {
      const sub = c.submissions.find((x) => x.id === submissionId)
      if (sub) {
        sub.status = 'FAILED'
        sub.reason = reason
      }
    }
    return null
  },
  'uploads:storeFileMetadata': (s, user, { storageId }, origin) => {
    needUser(s, user)
    return { url: `${origin}/api/storage/${storageId}` }
  },
}

const actions = {
  'uploadIngress:issueTicket': (s, user) => {
    needUser(s, user)
    return { url: '/__upload', token: 'fixture-token' }
  },
}

/** Runs one call with the run's delay and failure settings. */
export async function call(kind, run, user, name, args, origin) {
  const s = stateOf(run)
  const table =
    kind === 'query' ? queries : kind === 'mutation' ? mutations : actions
  const fn = table[name]
  if (!fn) return { status: 404, body: { error: `No fixture for ${name}` } }
  if (kind !== 'query') s.calls.push({ name, args, at: Date.now() })
  const delay = s.delays.get(name) ?? s.delays.get('*') ?? 0
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
  if (s.fails.get(name) || (kind !== 'query' && s.fails.get('*')))
    return {
      status: 503,
      body: { error: 'The fixture account is failing on purpose' },
    }
  try {
    return {
      status: 200,
      body: { value: fn(s, user, args ?? {}, origin) ?? null },
    }
  } catch (error) {
    return {
      status: 400,
      body: { error: error.message, data: error.data ?? null },
    }
  }
}
