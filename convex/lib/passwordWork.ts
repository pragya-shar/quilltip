import { Password } from '@convex-dev/auth/providers/Password'
import { retrieveAccount } from '@convex-dev/auth/server'
import { equalBytes } from '@noble/curves/utils'
import { getFunctionName, type FunctionArgs } from 'convex/server'
import { internal } from '../_generated/api'
import type { ActionCtx } from '../_generated/server'

// Use the pinned provider itself for both operations. No second encoding,
// work factor, normalization rule or password format.
type Crypto = {
  hashSecret(value: string): Promise<string>
  verifySecret(value: string, hash: string): Promise<boolean>
}
const { crypto } = (Password() as unknown as { options: { crypto: Crypto } })
  .options

// A minute is the reporting ceiling, never a deadline for password work.
export const MAX_PASSWORD_TIMING_MS = 60_000

type TimingContext = Pick<ActionCtx, 'runMutation'>

async function timed<T>(
  ctx: TimingContext,
  kind: 'hash' | 'verify',
  work: () => Promise<T>
): Promise<T> {
  const start = Date.now()
  try {
    return await work()
  } finally {
    const ms = Math.min(MAX_PASSWORD_TIMING_MS, Math.max(0, Date.now() - start))
    try {
      await ctx.runMutation(internal.auth.passwordTiming, { kind, ms })
    } catch {
      // A measurement must never change the provider's answer.
    }
  }
}

export function hashNewPassword(ctx: TimingContext, password: string) {
  return timed(ctx, 'hash', () => crypto.hashSecret(password))
}

// The result never leaves this action and its synchronous internal store
// call. Even on success the store must compare with the CURRENT credential.
// An account created or changed during the work cannot inherit the answer.
async function verifyPassword(
  ctx: Pick<ActionCtx, 'runQuery' | 'runMutation'>,
  id: string,
  password: string,
  purpose: 'provider' | 'confirmation'
) {
  const hash: string | null | false = await ctx.runQuery(
    internal.auth.passwordForCheck,
    { id, now: Date.now() }
  )
  if (hash === false) throw new Error('TooManyFailedAttempts')
  if (!hash) return ''
  const verify = () => crypto.verifySecret(password, hash)
  // Confirmation and passkey attachment retain their existing call order.
  const matches =
    purpose === 'provider' ? await timed(ctx, 'verify', verify) : await verify()
  return matches ? hash : ''
}

// Only the internal prepared store uses these callbacks. A create always
// fails verification against an existing account, including a racing insert.
export const CREATE_ONLY_PREFIX = '\u0000create-only\u0000'
const format = /^[0-9a-f]{32}:[0-9a-f]{128}$/
export function preparedCrypto(value: string): Crypto {
  return {
    async hashSecret() {
      const hash = value.startsWith(CREATE_ONLY_PREFIX)
        ? value.slice(CREATE_ONLY_PREFIX.length)
        : value
      if (!format.test(hash)) throw new Error('Invalid password preparation')
      return hash
    },
    async verifySecret(_unused, hash) {
      const encoder = new TextEncoder()
      return (
        format.test(value) &&
        equalBytes(encoder.encode(value), encoder.encode(hash))
      )
    },
  }
}

// Convex Auth 0.0.100 calls auth:store from its credentials actions. Intercept
// only the three password operations with a secret, after provider validation
// (including reset code verification). Never interpret client input as a
// prepared value. All other calls retain the SDK's store and session handling.
export function passwordAction<
  T extends Pick<ActionCtx, 'runMutation' | 'runQuery'>,
>(ctx: T, purpose: 'provider' | 'confirmation' = 'provider'): T {
  const runMutation: ActionCtx['runMutation'] = async (ref, ...rest) => {
    const input = rest[0] as FunctionArgs<typeof internal.auth.preparedStore>
    const args = input?.args
    if (
      getFunctionName(ref) !== 'auth:store' ||
      !args ||
      !('account' in args) ||
      args.provider !== 'password' ||
      args.account?.secret === undefined
    )
      return ctx.runMutation(ref, ...rest)
    const { id, secret } = args.account
    if (typeof secret !== 'string') throw new Error('InvalidSecret')
    let prepared: string
    switch (args.type) {
      case 'createAccountFromCredentials':
        if (!secret.startsWith(CREATE_ONLY_PREFIX))
          throw new Error('Expected create-only password')
        prepared =
          CREATE_ONLY_PREFIX +
          (await hashNewPassword(ctx, secret.slice(CREATE_ONLY_PREFIX.length)))
        break
      case 'modifyAccount':
        prepared = await hashNewPassword(ctx, secret)
        break
      case 'retrieveAccountWithCredentials':
        prepared = await verifyPassword(ctx, id, secret, purpose)
        break
      default:
        throw new Error('Unsupported password operation')
    }
    return ctx.runMutation(internal.auth.preparedStore, {
      args: { ...args, account: { id, secret: prepared } },
    })
  }
  return { ...ctx, runMutation }
}

export async function checkAccountPassword(
  ctx: ActionCtx,
  id: string,
  password: string
) {
  const { account } = await retrieveAccount(
    passwordAction(ctx, 'confirmation'),
    {
      provider: 'password',
      account: { id, secret: password },
    }
  )
  return account.userId
}
