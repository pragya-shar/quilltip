import type { BrowserContext } from '@playwright/test'

/** How the signed-in account's own row answers. */
export type JourneyAccount = 'reader' | 'test account' | 'no answer'

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

const READER = 'journey-user'
const STAFF = 'journey-staff'
/** A session whose account never answers. */
const UNKNOWN = 'journey-unknown'

/** What the auth library stores for one signed-in account. */
const sessionOf = (account: string, backendUrl: string) => {
  const space = backendUrl.replace(/[^a-zA-Z0-9]/g, '')
  return {
    [`__convexAuthJWT_${space}`]: sessionToken(account),
    [`__convexAuthRefreshToken_${space}`]: `${account}-refresh`,
  } as Record<string, string>
}

/** The account a token or a refresh token belongs to. */
const accountIn = (text: string) =>
  [STAFF, UNKNOWN].find((account) =>
    [text, Buffer.from(text.split('.')[1] ?? '', 'base64url').toString()].some(
      (part) => part.includes(account)
    )
  ) ?? READER

/** A session token of the shape the app reads; nothing checks its signature. */
function sessionToken(account: string) {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    sub: `${account}|journey-session`,
    iat: now,
    exp: now + 3600,
  }
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.x`
}

/**
 * Signs a browser in for analytics-consent-journey.ts: a held session, and
 * the live connection answered here. It confirms the session and answers
 * `users:getCurrentUser` only; every other read stays open. Returns what to
 * store in the browser, the same for one of our test accounts (`staff`) and
 * for an account that never answers (`unknown`), and the number of reads of
 * the account's row.
 */
export async function signInForJourney(
  context: BrowserContext,
  backendUrl: string,
  account: JourneyAccount
) {
  const reads = { count: 0 }
  await context.route('**/api/action', (route) => {
    const account = accountIn(route.request().postData() ?? '')
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        status: 'success',
        value: {
          tokens: {
            token: sessionToken(account),
            refreshToken: `${account}-refresh`,
          },
        },
        logLines: [],
      },
    })
  })
  await context.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    let version = { querySet: 0, identity: 0, ts: 'AAAAAAAAAAA=' }
    let clock = 0
    let who = READER
    const step = (next: Partial<typeof version>, modifications: object[]) => {
      const ts = Buffer.alloc(8)
      ts.writeUInt32LE(++clock)
      const endVersion = { ...version, ...next, ts: ts.toString('base64') }
      const startVersion = version
      version = endVersion
      socket.send(
        JSON.stringify({
          type: 'Transition',
          startVersion,
          endVersion,
          modifications,
        })
      )
    }
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as {
        type: string
        value?: string
        baseVersion: number
        newVersion: number
        modifications: { type: string; queryId: number; udfPath?: string }[]
      }
      if (message.type === 'Authenticate') {
        who = accountIn(message.value ?? '')
        step({ identity: message.baseVersion + 1 }, [])
      }
      if (message.type !== 'ModifyQuerySet') return
      const asked = message.modifications.filter(
        ({ type, udfPath }) =>
          type === 'Add' && udfPath === 'users:getCurrentUser'
      )
      reads.count += asked.length
      const row = {
        _id: who,
        _creationTime: 1,
        username: 'journey',
        passkeyAccount: false,
        ...(account === 'test account' || who === STAFF
          ? { isTestAccount: true }
          : {}),
      }
      step(
        { querySet: message.newVersion },
        account === 'no answer' || who === UNKNOWN
          ? []
          : asked.map(({ queryId }) => ({
              type: 'QueryUpdated',
              queryId,
              value: row,
              logLines: [],
              journal: null,
            }))
      )
    })
  })
  return {
    reads,
    storage: sessionOf(READER, backendUrl),
    staff: sessionOf(STAFF, backendUrl),
    unknown: sessionOf(UNKNOWN, backendUrl),
  }
}
