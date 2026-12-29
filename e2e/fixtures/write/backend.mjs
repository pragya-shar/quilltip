// The account, as the write suite's fixture plays it: drafts, users,
// handles, uploads and publishing, behaving as convex/write.ts,
// articles.ts, handles.ts and users.ts do (write:saveDraft refuses a stale
// base and repeats a create by its client id; a published article is
// locked). State is kept per run, so tests in parallel do not see each
// other; two browser contexts on one run are two devices on one account.
// Controls: delay and fail by function name.

import {
  articleId as chainArticleId,
  articleRef,
} from '../../../lib/stellar/v2/ids.ts'
import { bytesToHex } from '../../../convex/lib/chain/ids.ts'
import {
  MIN_PUBLISHABLE_TITLE_LENGTH,
  isPublishBlockedArticleTitle,
} from '../../../convex/lib/articleTitle.ts'
import {
  canonicalText,
  normalizePassageText,
} from '../../../lib/passages/sentences.ts'
import { documentShapeProblem } from '../../../convex/lib/write/document.ts'
import { sameExtras, shownExtras } from '../../../lib/drafts/publishExtras.ts'
import { answerDesk, answerIndex, answerRecord } from './collectible.ts'
import { FIXTURE_CORE, MOVED, PASSPHRASE, WRITER } from './fake-stellar.ts'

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

/** Holds every call of one function, or lets the held ones go on. */
export function hold(s, name, on) {
  if (!on) {
    s.holds.get(name)?.release()
    s.holds.delete(name)
  } else if (!s.holds.has(name)) {
    let release
    const released = new Promise((resolve) => (release = resolve))
    s.holds.set(name, { released, release })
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
      // A newcomer: no name, a generated handle, no receiving address.
      [
        'u5',
        {
          _id: 'u5',
          name: '',
          username: 'q5555555555abcdef012',
          verified: false,
          // Made as the run starts: within the first-profile window.
          _creationTime: Date.now(),
        },
      ],
    ]),
    articles: new Map(),
    /** `${author}:${clientId}` to the draft a create made. */
    clientIds: new Map(),
    delays: new Map(),
    /** By function name: the calls waiting for `/__hold?on=0`. */
    holds: new Map(),
    fails: new Map(),
    /** Functions that answer null, whatever they know. */
    nulls: new Set(),
    refusals: new Map(),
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

/** The indexer reads a sent request from the network a moment later:
 * confirmed, or (as a control asks) failed or expired. */
function settleLater(s, c, sub) {
  const outcome = s.chainOutcome ?? 'confirmed'
  setTimeout(() => {
    if (outcome === 'failed' || outcome === 'expired') {
      sub.status = outcome === 'failed' ? 'FAILED' : 'EXPIRED'
      return
    }
    sub.status = 'CONFIRMED'
    // A move, proposed and then accepted (the writer's new address).
    if (sub.prepared.kind === 'author_propose') {
      c.registration.pendingAuthor = sub.prepared.newAuthor
      c.registration.pendingAuthorLiveUntil = sub.prepared.liveUntilLedger
    } else if (sub.prepared.kind === 'author_accept')
      c.registration = {
        ...c.registration,
        authorAddress: sub.prepared.newAuthor,
        pendingAuthor: null,
        pendingAuthorLiveUntil: null,
      }
    else
      c.registration = {
        status: 'REGISTERED',
        articleKey: sub.prepared.articleKey,
      }
  }, s.confirmAfterMs ?? 1500)
}

/**
 * A request for `articleId` already sent, as by a passkey approval made
 * before a reload (`/__chain?sent=`): the account's record says it was
 * sent, and it settles as a sent one does.
 */
export function markSent(s, articleId) {
  const c = s.chain.get(articleId) ?? { registration: null, submissions: [] }
  s.chain.set(articleId, c)
  const sub = {
    id: newId('c'),
    requestId: newId('r'),
    status: 'SUBMITTED',
    prepared: {
      kind: 'register',
      maxTime: Math.floor(Date.now() / 1000) + 300,
      articleKey: 'cd'.repeat(32),
    },
  }
  c.submissions.push(sub)
  settleLater(s, c, sub)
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

const CLIENT_ID = /^l-[0-9a-f-]{36}$/
const MAX_DOCUMENT_JSON_BYTES = 800 * 1024
const refuse = (code, extra = {}) => {
  throw new AccountError(code, { code, ...extra })
}
const textOf = (node) =>
  !node || typeof node !== 'object'
    ? ''
    : node.type === 'text'
      ? (node.text ?? '')
      : (node.content ?? []).map(textOf).join(node.type === 'doc' ? '\n' : '')
const firstLineOf = (content) =>
  (content?.content ?? [])
    .map(textOf)
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .find((t) => t) ?? ''
const wordsOf = (content) => textOf(content).split(/\s+/).filter(Boolean).length
/** The account's clock for one article: always after its last save. */
const nextUpdatedAt = (s, previous) => Math.max(now(s), previous + 1)

const mine = (s, user) =>
  user ? [...s.articles.values()].filter((a) => a.authorId === user) : []
function pageOf(rows, { numItems, cursor }) {
  const from = cursor ? Number(cursor) : 0
  const to = from + Math.max(1, Math.floor(numItems))
  return {
    page: rows.slice(from, to),
    isDone: to >= rows.length,
    continueCursor: String(Math.min(to, rows.length)),
  }
}

const queries = {
  'shares:resolve': (s, _user, { code }) => {
    const line = s.lines?.get(code)
    if (!line) return null
    const a = s.articles.get(articleArg(line.article.id))
    if (!a?.published) return null
    return {
      ...line,
      article: { ...line.article, contentVersion: a.contentVersion },
    }
  },
  // The desk's paged reads (write.deskDrafts, write.deskPublished): a page
  // of summary rows in order; `cursor` is the offset of the next row.
  'write:deskDrafts': (s, user, { paginationOpts }) =>
    pageOf(
      mine(s, user)
        .filter((a) => !a.published)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((a) => {
          // As convex/write.ts: the caller's own device id of the draft.
          const known = [...s.clientIds].find(
            ([key, id]) => id === a._id && key.startsWith(`${user}:`)
          )
          return {
            _id: a._id,
            title: a.title,
            firstLine: firstLineOf(a.content),
            words: wordsOf(a.content),
            updatedAt: a.updatedAt,
            ...(known ? { clientId: known[0].slice(user.length + 1) } : {}),
          }
        }),
      paginationOpts
    ),
  'write:deskPublished': (s, user, { paginationOpts }) => {
    const u = s.users.get(user)
    return pageOf(
      mine(s, user)
        .filter((a) => a.published)
        .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
        .map((a) => {
          const state = queries['publishing:registrationState'](s, user, {
            articleId: a._id,
          })
          const tips =
            state.state === 'registered'
              ? { state: state.state, payoutOutdated: state.payoutOutdated }
              : { state: state.state }
          return {
            _id: a._id,
            title: a.title,
            slug: a.slug,
            authorUsername: u?.username ?? a.authorUsername,
            publishedAt: a.publishedAt ?? null,
            tips,
          }
        }),
      paginationOpts
    )
  },
  'users:getCurrentUser': (s, user) => {
    if (!user) return null
    const u = s.users.get(user)
    return u ? { _id: u._id, name: u.name, username: u.username } : null
  },
  'articles:getArticleById': (s, user, { id }) => {
    const a = s.articles.get(articleArg(id))
    if (!a) return null
    const isAuthor = a.authorId === user
    if (!a.published && !isAuthor) return null
    const { writerNotes, arweaveStatus, ...rest } = a
    delete rest.mintProgress
    delete rest.nftRecord
    delete rest.deskStatus
    const author = s.users.get(a.authorId)
    return {
      ...rest,
      author: author
        ? {
            id: author._id,
            name: author.name,
            stellarAddress: author.verified ? WRITER.publicKey() : null,
          }
        : null,
      ...(isAuthor ? { writerNotes } : {}),
      ...(arweaveStatus === 'verified' ||
      (isAuthor && !(arweaveStatus === 'pending' && !s.permanentStorage))
        ? { arweaveStatus }
        : {}),
    }
  },
  // An article's collectible: its seeded answers, else what the account says
  // of an article without one (collectible.ts).
  'nftsV2:getMintProgress': (s, _user, { articleId }) =>
    answerIndex(s.articles.get(articleArg(articleId)), articleId, {
      chainV2: s.chainV2,
      registered: s.chain.get(articleId)?.registration?.status === 'REGISTERED',
    }),
  'nftAutoMintStore:deskStatus': (s, user, { articleId }) => {
    const article = s.articles.get(articleArg(articleId))
    return user && article?.authorId === user ? answerDesk(article) : null
  },
  'nfts:getNFTByArticle': (s, _user, { articleId }) =>
    answerRecord(s.articles.get(articleArg(articleId)), articleId),
  'permanentStorage:isEnabled': (s) => s.permanentStorage,
  // Whether passkeys can be made here (`/__passkey?registration=1`):
  // closed by default, as on a deployment.
  'passkeys:registrationIsOpen': (s) => s.passkeyRegistration === true,
  // The writer's passkey account (`/__passkey`): none by default.
  'passkeys:myPasskey': (s, user) => {
    const stage = user ? s.passkeys?.get(user) : undefined
    if (!stage || stage === 'none') return null
    return {
      backedUp: true,
      // No birth proof in this fixture, even for a ready account.
      signer: null,
      account:
        stage === 'wallet'
          ? null
          : {
              contractId: stage === 'ready' ? 'CFIXTURE' : null,
              stage,
              birth: null,
              keyScope: null,
            },
    }
  },
  'walletLink:getMyWalletLink': (s, user) => {
    const u = user && s.users.get(user)
    if (!u) return null
    // As the account answers it: no wallet at all is 'none'.
    return u.verified
      ? { state: 'verified', address: confirmedOf(s).publicKey() }
      : { state: 'none', address: null, verifiedAt: null }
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
  'publishing:registrationState': (s, user, { articleId }) => {
    const a = s.articles.get(articleArg(articleId))
    if (!user || !a || a.authorId !== user) return null
    const published = a.published
    if (!s.chainV2) return { state: 'unavailable', published }
    const c = s.chain.get(articleId)
    if (c?.registration?.status === 'REGISTERED')
      return {
        state: 'registered',
        published,
        payoutOutdated: outdated(s, c),
      }
    const last = c?.submissions.at(-1) ?? null
    if (last && ['PREPARED', 'SUBMITTED'].includes(last.status))
      return { state: 'pending', published }
    const verified = s.users.get(user)?.verified
    const next = !published
      ? 'publish'
      : !verified
        ? 'verify_wallet'
        : last && ['FAILED', 'EXPIRED'].includes(last.status)
          ? 'retry'
          : 'turn_on'
    return { state: 'not_registered', published, next }
  },
  'chain/articles:getRegistration': (s, user, { articleId }) => {
    const a = s.articles.get(articleId)
    if (!a || a.authorId !== user) return null
    const c = s.chain.get(articleId)
    const last = c?.submissions.at(-1) ?? null
    const registered = c?.registration?.status === 'REGISTERED'
    return {
      v2Enabled: s.chainV2,
      network: 'testnet',
      published: a.published,
      registration: c?.registration
        ? {
            ...c.registration,
            authorAddress: c.registration.authorAddress ?? WRITER.publicKey(),
            pendingAuthor: c.registration.pendingAuthor ?? null,
            pendingAuthorLiveUntil:
              c.registration.pendingAuthorLiveUntil ?? null,
          }
        : null,
      submission: last
        ? {
            id: last.id,
            kind: last.prepared.kind,
            status: last.status,
            maxTime: last.prepared.maxTime,
            needsReview: false,
            canRetry: ['FAILED', 'EXPIRED'].includes(last.status),
          }
        : null,
      // The writer's confirmed address is no longer the one tips go to.
      payoutOutdated: registered && outdated(s, c),
      // A move proposed to the writer's confirmed address, open until it
      // lapses (`/__chain?lapsed=1`).
      canAccept:
        registered &&
        c.registration.pendingAuthor === confirmedOf(s).publicKey() &&
        !lapsedBy(s, c, indexerLedger(s)),
      moveLapsed:
        !!c?.registration?.pendingAuthor && lapsedBy(s, c, indexerLedger(s)),
      // Core paused (`/__chain?corePaused=1`): no move until it resumes.
      corePaused: s.corePaused === true,
    }
  },
}

const mutations = {
  'shares:create': (
    s,
    _user,
    { articleId, passage, text: shown, contentVersion }
  ) => {
    const a = s.articles.get(articleArg(articleId))
    if (!a?.published) refuse('not-published')
    const { startOffset, endOffset } = passage
    const text = normalizePassageText(
      canonicalText(a.content).text.slice(startOffset, endOffset)
    )
    if (!text) refuse('invalid-passage')
    if (text !== shown || contentVersion !== a.contentVersion)
      refuse('LINE_CHANGED')
    s.lines ??= new Map()
    const code = 'qtabcde' + 'abcdefgh'[s.lines.size]
    s.lines.set(code, {
      status: 'exact',
      article: { id: articleId, contentVersion: a.contentVersion ?? 1 },
      passage: { startOffset, endOffset, text },
    })
    return { code }
  },
  // Setting the account up again (`/__passkey?retry=0` refuses it).
  'passkeyAccountStore:retryMyAccount': (s, user) => {
    needUser(s, user)
    if (s.passkeyRetry === false) return false
    s.passkeys?.set(user, 'setting-up')
    return true
  },
  'write:saveDraft': (s, user, args) => {
    if (!user || !s.users.has(user)) refuse('not-signed-in')
    if (args.id === undefined) {
      if (args.forAccount === undefined) refuse('base-required')
      if (args.forAccount !== user) refuse('WRONG_ACCOUNT')
    } else if (args.forAccount !== undefined && args.forAccount !== user) {
      refuse('WRONG_ACCOUNT')
    }
    const title = args.title ?? ''
    if (title.length > 200) refuse('title-too-long', { max: 200 })
    if (args.clientId !== undefined && !CLIENT_ID.test(args.clientId))
      refuse('invalid-client-id')
    // The account's own check of what it stores (nesting, lists, shape).
    const shape = documentShapeProblem(args.content)
    if (shape) refuse(shape.code, shape)
    const bytes = new TextEncoder().encode(
      JSON.stringify(args.content ?? null)
    ).length
    if (bytes > MAX_DOCUMENT_JSON_BYTES) refuse('draft-too-large')
    if (args.id) {
      if (args.baseUpdatedAt === undefined) refuse('base-required')
      const a = s.articles.get(articleArg(args.id))
      if (!a || a.authorId !== user) refuse('draft-not-found')
      if (a.published) refuse('draft-published')
      if (args.baseUpdatedAt !== a.updatedAt)
        refuse('draft-changed', { updatedAt: a.updatedAt })
      const updatedAt = nextUpdatedAt(s, a.updatedAt)
      Object.assign(a, {
        title,
        content: args.content,
        updatedAt,
        slug: title !== a.title ? slugify(title) : a.slug,
      })
      return { id: a._id, updatedAt, created: false }
    }
    if (args.clientId !== undefined) {
      const known = s.clientIds.get(`${user}:${args.clientId}`)
      const existing = known && s.articles.get(known)
      if (existing && existing.authorId === user) {
        // The draft this id made was published since.
        if (existing.published) refuse('draft-published')
        return {
          id: existing._id,
          updatedAt: existing.updatedAt,
          created: false,
        }
      }
      if (known) s.clientIds.delete(`${user}:${args.clientId}`)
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
      tags: [],
      published: false,
      authorId: user,
      authorUsername: u.username,
      authorName: u.name,
      createdAt: at,
      updatedAt: at,
    })
    if (args.clientId !== undefined)
      s.clientIds.set(`${user}:${args.clientId}`, id)
    return { id, updatedAt: at, created: true }
  },
  'write:publish': (
    s,
    user,
    {
      id,
      baseUpdatedAt,
      permanentCopy,
      removeCover,
      removeTags,
      shown,
      forAccount,
    }
  ) => {
    if (!user || !s.users.has(user)) refuse('not-signed-in')
    if (forAccount === undefined || forAccount !== user) refuse('WRONG_ACCOUNT')
    const u = s.users.get(user)
    const a = s.articles.get(articleArg(id))
    if (!a || a.authorId !== user) refuse('draft-not-found')
    if (a.published) refuse('already-published')
    // As write.publish: a cover or tags other than the sheet showed is a
    // change.
    const extras = shownExtras(a)
    if (baseUpdatedAt !== a.updatedAt || !shown || !sameExtras(extras, shown))
      refuse('draft-changed', { updatedAt: a.updatedAt })
    const bytes = new TextEncoder().encode(
      JSON.stringify(a.content ?? null)
    ).length
    if (bytes > MAX_DOCUMENT_JSON_BYTES) refuse('document-too-large')
    // The publish rules, as the account's typed refusals. Tips never hold
    // publishing back: no receiving address is needed to publish.
    if (isPublishBlockedArticleTitle(a.title))
      refuse('title-required', { minLength: MIN_PUBLISHABLE_TITLE_LENGTH })
    if (!hasText(a.content)) refuse('body-empty')
    if (!a.authorUsername?.trim()) refuse('username-required')
    const updatedAt = nextUpdatedAt(s, a.updatedAt)
    a.published = true
    a.contentVersion = 1
    a.publishedAt = updatedAt
    a.updatedAt = updatedAt
    a.authorUsername = u.username
    // As write.publish: tags and the cover are kept unless the writer
    // removed them on the sheet.
    a.tags = removeTags === true ? [] : extras.tags
    if (removeCover === true || !extras.cover) delete a.coverImage
    else a.coverImage = extras.cover
    // A permanent copy only when asked for and this deployment stores one.
    if (
      permanentCopy === true &&
      s.permanentStorage &&
      (!a.arweaveStatus || a.arweaveStatus === 'failed')
    )
      a.arweaveStatus = 'pending'
    return {
      id: a._id,
      slug: a.slug,
      contentHash: 'fixture',
      contentVersion: 1,
      updatedAt,
    }
  },
  'articles:deleteArticle': (s, user, { id }) => {
    needUser(s, user)
    const a = s.articles.get(articleArg(id))
    // As the server answers: a missing article and another author's alike.
    if (!a || a.authorId !== user) throw new AccountError('Article not found')
    if (a.published)
      throw new AccountError(
        'Published articles cannot be deleted from Quilltip'
      )
    s.articles.delete(id)
    // Its id record goes too: a later create with that id makes a new one.
    for (const [key, value] of s.clientIds)
      if (value === id) s.clientIds.delete(key)
    return { success: true }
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
  // As convex/handles.ts checkHandleSignedOut: free, taken or invalid.
  'handles:checkHandleSignedOut': (s, _user, { handle }) => {
    const h = handle.trim()
    if (handleError(h)) return { status: 'invalid' }
    const taken = [...s.users.values()].some(
      (o) => o.username.toLowerCase() === h.toLowerCase()
    )
    return { status: taken ? 'taken' : 'available' }
  },
  // As convex/handles.ts: only an account made in the last ten minutes,
  // still with its generated handle, takes the name and link.
  'handles:keepFirstProfile': (s, user, { name, handle, forAccount }) => {
    const u = needUser(s, user)
    if (forAccount === undefined || forAccount !== u._id)
      refuse('WRONG_ACCOUNT')
    const refuse = (reason) => ({ kept: false, reason })
    if (Date.now() - (u._creationTime ?? 0) > 10 * 60 * 1000)
      return refuse('not-new')
    if (!/^q[0-9a-f]{19}$|^reader_[a-z2-9]{5}$/.test(u.username))
      return refuse('has-link')
    const n = name.trim()
    if (!n || n.length > 50) return refuse('name')
    const h = handle.trim()
    if (handleError(h)) return refuse('link')
    if (
      [...s.users.values()].some(
        (o) => o._id !== u._id && o.username.toLowerCase() === h.toLowerCase()
      )
    )
      return refuse('taken')
    u.name = n
    u.username = h
    for (const a of s.articles.values())
      if (a.authorId === u._id) a.authorUsername = h
    return { kept: true, username: h }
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
    // As the server: a missing article and another writer's get one
    // answer, and the configuration is checked after both.
    const a = s.articles.get(articleArg(articleId))
    if (!a || a.authorId !== user) fail('NOT_FOUND', 'Article not found.')
    if (!s.chainV2)
      fail('CHAIN_V2_DISABLED', 'Tips on Stellar are not enabled.')
    if (!a.published) fail('NOT_PUBLISHED', 'Publish the article first.')
    if (!u.verified) fail('NO_WALLET', 'Connect a receiving wallet first.')
    const c = s.chain.get(articleId) ?? { registration: null, submissions: [] }
    s.chain.set(articleId, c)
    if (c.registration?.status === 'REGISTERED')
      fail('ALREADY_REGISTERED', 'Tips are already enabled for this article.')
    const prior = c.submissions.find((x) => x.requestId === requestId)
    // As the account: a sent request is open, and a prepared one until its
    // time bound.
    const nowSeconds = Math.floor(Date.now() / 1000)
    const open = c.submissions.find(
      (x) =>
        x.status === 'SUBMITTED' ||
        (x.status === 'PREPARED' && nowSeconds <= x.prepared.maxTime)
    )
    if (!prior && open)
      fail(
        'PENDING',
        'A transaction for this article is still in progress. Wait for it to finish.'
      )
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
  // Moving a paused article: the address it pays proposes, the writer's
  // confirmed address accepts (convex/chain/articles.ts).
  'chain/articles:prepareAuthorProposal': (
    s,
    user,
    { articleId, requestId, currentLedger, newAuthor }
  ) =>
    prepareMove(s, user, articleId, requestId, 'author_propose', (c) => {
      const to = confirmedOf(s).publicKey()
      if (s.corePaused === true) moveFail('PAUSED', MOVE_PAUSED)
      // Changed on another device: the account holds a newer wallet than
      // the page shows (`/__chain?walletChangedElsewhere=1`).
      const held = s.walletChangedElsewhere === true ? CHANGED_ELSEWHERE : to
      if (newAuthor !== held)
        moveFail(
          'WALLET_CHANGED',
          'Your wallet for earnings changed. Reload this page to see your current wallet, then try again.'
        )
      const base = Math.max(currentLedger, indexerLedger(s))
      if (c.registration.pendingAuthor === to && !lapsedBy(s, c, base))
        moveFail(
          'ALREADY_PROPOSED',
          'The move is ready. Accept it with your new wallet.'
        )
      return {
        signer: c.registration.authorAddress ?? WRITER.publicKey(),
        newAuthor: to,
        liveUntilLedger: base + 7 * 17_280,
      }
    }),
  'chain/articles:prepareAuthorAccept': (
    s,
    user,
    { articleId, requestId, currentLedger }
  ) =>
    prepareMove(s, user, articleId, requestId, 'author_accept', (c) => {
      const to = confirmedOf(s).publicKey()
      if (s.corePaused === true) moveFail('PAUSED', MOVE_PAUSED)
      if (c.registration.pendingAuthor !== to)
        moveFail(
          'NO_PENDING_AUTHOR',
          'No move to your current wallet is waiting. Start the move first.'
        )
      if (lapsedBy(s, c, Math.max(currentLedger, indexerLedger(s))))
        moveFail(
          'MOVE_LAPSED',
          'The move was not accepted in time. Start it again.'
        )
      return { signer: to, newAuthor: to, liveUntilLedger: null }
    }),
  'chain/submissions:recordSubmitted': (s, user, { submissionId, txHash }) => {
    needUser(s, user)
    for (const [articleId, c] of s.chain) {
      const sub = c.submissions.find((x) => x.id === submissionId)
      if (!sub) continue
      sub.status = 'SUBMITTED'
      sub.txHash = txHash
      settleLater(s, c, sub)
      void articleId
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

/** The writer's confirmed address: `MOVED` once their wallet changed. */
/** A wallet confirmed on another device that this page has not read. */
const CHANGED_ELSEWHERE =
  'GNEWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

function confirmedOf(s) {
  return s.payoutOutdated === true ? MOVED : WRITER
}

/** Tips pay an address that is not the writer's confirmed one. */
function outdated(s, c) {
  return (
    s.payoutOutdated === true &&
    (c.registration?.authorAddress ?? WRITER.publicKey()) !==
      confirmedOf(s).publicKey()
  )
}

const MOVE_PAUSED =
  'Moving tips is on hold while tipping is paused. Try again later.'

/** The ledger the account's indexer last saw (`/__chain?indexer=N`):
 * the network's own (100) unless a test holds it behind or ahead. */
function indexerLedger(s) {
  return s.indexerLedger ?? 100
}

/** A move proposal past its last ledger by `ledger`, as Core judges it
 * (strictly after), or forced lapsed (`/__chain?lapsed=1`). */
function lapsedBy(s, c, ledger) {
  if (s.moveLapsed === true) return true
  const until = c?.registration?.pendingAuthorLiveUntil
  return typeof until === 'number' && ledger > until
}

function moveFail(code, message) {
  throw new AccountError(message, { code, message })
}

/** A move request for a registered article, as the account prepares it:
 * one open request at a time, the same record for a repeated id. */
function prepareMove(s, user, articleId, requestId, kind, shape) {
  needUser(s, user)
  const a = s.articles.get(articleArg(articleId))
  if (!a || a.authorId !== user) moveFail('NOT_FOUND', 'Article not found.')
  const c = s.chain.get(articleId)
  if (c?.registration?.status !== 'REGISTERED')
    moveFail('NOT_REGISTERED', 'Tips are not on for this article.')
  const prior = c.submissions.find((x) => x.requestId === requestId)
  const nowSeconds = Math.floor(Date.now() / 1000)
  const open = c.submissions.find(
    (x) =>
      x.status === 'SUBMITTED' ||
      (x.status === 'PREPARED' && nowSeconds <= x.prepared.maxTime)
  )
  if (!prior && open)
    moveFail(
      'PENDING',
      'A transaction for this article is still in progress. Wait for it to finish.'
    )
  const author = c.registration.authorAddress ?? WRITER.publicKey()
  const submission = prior ?? {
    id: newId('c'),
    requestId,
    status: 'PREPARED',
    prepared: {
      kind,
      contractId: FIXTURE_CORE,
      networkPassphrase: PASSPHRASE,
      maxTime: nowSeconds + 300,
      articleKey: c.registration.articleKey,
      articleRef: null,
      author,
      contentHash: null,
      arweaveId: null,
      splits: [],
      ...shape(c),
    },
  }
  if (!prior) c.submissions.push(submission)
  return {
    ...submission.prepared,
    submissionId: submission.id,
    existing: !!prior,
  }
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
  await s.holds.get(name)?.released
  // A refusal by code, as the account gives it (`/__refuse`).
  const refusal = s.refusals.get(name)
  if (refusal) {
    const data = typeof refusal === 'string' ? { code: refusal } : refusal
    return { status: 400, body: { error: data.code, data } }
  }
  if (s.fails.get(name) || (kind !== 'query' && s.fails.get('*')))
    return {
      status: 503,
      body: { error: 'The fixture account is failing on purpose' },
    }
  if (s.nulls.has(name)) return { status: 200, body: { value: null } }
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
