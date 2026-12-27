import type { BrowserContext } from '@playwright/test'

/** How the signed-in account's own row answers. */
export type JourneyAccount = 'reader' | 'test account' | 'no answer'

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

/** A session token of the shape the app reads; nothing checks its signature. */
function sessionToken() {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    sub: 'journey-user|journey-session',
    iat: now,
    exp: now + 3600,
  }
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.x`
}

/**
 * Signs a browser in for analytics-consent-journey.ts: a held session, and
 * the live connection answered here. It confirms the session and answers
 * `users:getCurrentUser` only; every other read stays open. Returns what to
 * store in the browser and the number of reads of the account's row.
 */
export async function signInForJourney(
  context: BrowserContext,
  backendUrl: string,
  account: JourneyAccount
) {
  const reads = { count: 0 }
  const token = sessionToken()
  await context.route('**/api/action', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        status: 'success',
        value: { tokens: { token, refreshToken: 'journey-refresh' } },
        logLines: [],
      },
    })
  )
  await context.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    let version = { querySet: 0, identity: 0, ts: 'AAAAAAAAAAA=' }
    let clock = 0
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
        baseVersion: number
        newVersion: number
        modifications: { type: string; queryId: number; udfPath?: string }[]
      }
      if (message.type === 'Authenticate')
        step({ identity: message.baseVersion + 1 }, [])
      if (message.type !== 'ModifyQuerySet') return
      const asked = message.modifications.filter(
        ({ type, udfPath }) =>
          type === 'Add' && udfPath === 'users:getCurrentUser'
      )
      reads.count += asked.length
      const row = {
        _id: 'journey-user',
        _creationTime: 1,
        username: 'journey',
        passkeyAccount: false,
        ...(account === 'test account' ? { isTestAccount: true } : {}),
      }
      step(
        { querySet: message.newVersion },
        account === 'no answer'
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
  const space = backendUrl.replace(/[^a-zA-Z0-9]/g, '')
  return {
    reads,
    storage: {
      [`__convexAuthJWT_${space}`]: token,
      [`__convexAuthRefreshToken_${space}`]: 'journey-refresh',
    } as Record<string, string>,
  }
}
