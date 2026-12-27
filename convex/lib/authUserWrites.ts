import type { convexAuth } from '@convex-dev/auth/server'
import type {
  ApiFromModules,
  FunctionArgs,
  FunctionReturnType,
  RegisteredMutation,
} from 'convex/server'
import { ConvexError } from 'convex/values'
import { bindingIsCurrent, bindingStatus, sessionBinding } from './liveSession'
import type { Doc, Id } from '../_generated/dataModel'
import {
  action,
  type ActionCtx,
  internalMutation,
  type MutationCtx,
} from '../_generated/server'
import { isStorableHandle } from '../../lib/profile/handleRules'
import {
  cleanProfileText,
  PROFILE_AVATAR_MAX_LENGTH,
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
} from '../../lib/profile/profileRules'
import { deliveryEmail, EMAIL_MAX_LENGTH, signUpAddress } from './email'

export const SIGN_UP_NAME_TOO_LONG = 'SIGN_UP_NAME_TOO_LONG'
export const SIGN_UP_EMAIL_TOO_LONG = 'SIGN_UP_EMAIL_TOO_LONG'
export const INVALID_EMAIL = 'INVALID_EMAIL'

export function validatedSignUpEmail(value: unknown): string {
  if (
    typeof value === 'string' &&
    deliveryEmail(value).length > EMAIL_MAX_LENGTH
  )
    throw new ConvexError(SIGN_UP_EMAIL_TOO_LONG)
  const email = signUpAddress(value)
  if (email === null) throw new ConvexError(INVALID_EMAIL)
  return email
}

const profileFields = [
  'name',
  'bio',
  'avatar',
  'username',
  'usernameLower',
  'email',
] as const
const limits = {
  name: [PROFILE_NAME_MAX_LENGTH, SIGN_UP_NAME_TOO_LONG],
  bio: [PROFILE_BIO_MAX_LENGTH, 'PROFILE_BIO_TOO_LONG'],
  avatar: [PROFILE_AVATAR_MAX_LENGTH, 'PROFILE_AVATAR_TOO_LONG'],
} as const

function checkedValue(
  field: (typeof profileFields)[number],
  value: string
): string {
  if (field === 'email') return validatedSignUpEmail(value)
  if (field === 'username' || field === 'usernameLower') {
    if (
      !isStorableHandle(value) ||
      (field === 'usernameLower' && value !== value.toLowerCase())
    )
      throw new ConvexError('PROFILE_HANDLE_INVALID')
    return value
  }
  const cleaned = field === 'avatar' ? value.trim() : cleanProfileText(value)
  const [limit, code] = limits[field]
  if (cleaned.length > limit) throw new ConvexError(code)
  return cleaned
}

function profileWrite(
  input: Record<string, unknown>,
  previous: Doc<'users'> | null,
  reset: boolean
): Record<string, unknown> {
  const fields = { ...input }
  if (reset) {
    // The SDK supplies the email from the redeemed code. Reset delivery uses
    // that account address with its ends trimmed. Keep a verification time
    // only if the delivered address is the email still on the profile.
    const verifiedEmail = fields.email
    delete fields.email
    if (
      typeof verifiedEmail !== 'string' ||
      previous?.email !== deliveryEmail(verifiedEmail)
    ) {
      delete fields.emailVerificationTime
    }
  }
  for (const field of profileFields) {
    if (!Object.prototype.hasOwnProperty.call(fields, field)) continue
    const value = fields[field]
    if (previous && value === previous[field]) {
      delete fields[field]
      continue
    }
    if (typeof value !== 'string') continue
    const checked = checkedValue(field, value)
    if (previous && checked === previous[field]) delete fields[field]
    else fields[field] = checked
  }
  return fields
}

function checkPasswordId(value: unknown) {
  if (validatedSignUpEmail(value) !== value)
    throw new ConvexError(INVALID_EMAIL)
}

function checkedWriter(
  db: MutationCtx['db'],
  reset: boolean,
  newPasswordId: string | undefined
): MutationCtx['db'] {
  return {
    ...db,
    insert: (table, value) => {
      if (table === 'users') {
        if (newPasswordId !== undefined) checkPasswordId(newPasswordId)
        const checked = profileWrite(value, null, false)
        return db.insert(table, checked as typeof value)
      }
      if (
        table === 'authAccounts' &&
        'provider' in value &&
        value.provider === 'password' &&
        'providerAccountId' in value
      ) {
        checkPasswordId(value.providerAccountId)
      }
      return db.insert(table, value)
    },
    // The pinned Auth SDK uses the two-argument patch overload.
    patch: (async (
      ...args:
        | [string, Record<string, unknown>]
        | [string, string, Record<string, unknown>]
    ) => {
      const [id, value] = args.length === 2 ? args : [args[1], args[2]]
      let update = value
      const userId = db.normalizeId('users', id)
      if (
        userId &&
        (profileFields.some((field) =>
          Object.prototype.hasOwnProperty.call(value, field)
        ) ||
          (reset &&
            Object.prototype.hasOwnProperty.call(
              value,
              'emailVerificationTime'
            )))
      ) {
        if (newPasswordId !== undefined) checkPasswordId(newPasswordId)
        update = profileWrite(value, await db.get(userId), reset)
      } else if (
        reset &&
        Object.prototype.hasOwnProperty.call(value, 'emailVerified') &&
        db.normalizeId('authAccounts', id)
      ) {
        const { emailVerified: _, ...other } = value
        update = other
      }
      if (Object.keys(update).length === 0) return
      if (args.length === 2) await db.patch(id as Doc<'users'>['_id'], update)
      else await db.patch(args[0] as 'users', id as Doc<'users'>['_id'], update)
    }) as MutationCtx['db']['patch'],
  }
}

// The password reset provider also supplies a session ID. Only sessions
// created by the passkey ceremony have a binding and a one-use permit.
async function checkIssuance(
  ctx: MutationCtx,
  sessionId: Id<'authSessions'>,
  userId: string | undefined
) {
  const session = await ctx.db.get(sessionId)
  if (
    !session ||
    session.userId !== userId ||
    session.expirationTime <= Date.now()
  )
    throw new ConvexError('SIGN_IN_AGAIN')
  const binding = await sessionBinding(ctx, sessionId)
  const permit = await ctx.db
    .query('passkeySessionIssuances')
    .withIndex('by_session', (q) => q.eq('sessionId', sessionId))
    .unique()
  if (!binding && !permit) return
  if (
    !binding ||
    !permit ||
    permit.bindingId !== binding._id ||
    permit.expiresAt <= Date.now() ||
    !(await bindingIsCurrent(ctx, binding))
  )
    throw new ConvexError('SIGN_IN_AGAIN')
  await ctx.db.delete(permit._id)
}

// Inspect only the SDK's successful result. Its validation and invalidation
// run first. Throwing here rolls the refresh transaction back.
async function checkRefreshedSession(ctx: MutationCtx, result: unknown) {
  if (result === null) return
  if (
    !result ||
    typeof result !== 'object' ||
    !('refreshToken' in result) ||
    typeof result.refreshToken !== 'string'
  )
    throw new ConvexError('SIGN_IN_AGAIN')
  const sessionId = ctx.db.normalizeId(
    'authSessions',
    result.refreshToken.split('|')[1] ?? ''
  )
  if (!sessionId) throw new ConvexError('SIGN_IN_AGAIN')
  const binding = await sessionBinding(ctx, sessionId)
  if (!binding) return
  const status = await bindingStatus(ctx, binding)
  if (status === 'retired') throw new ConvexError('SESSION_RETIRED')
  if (status !== 'current') throw new ConvexError('SIGN_IN_AGAIN')
}

/**
 * Re-register the SDK mutation with its original validators and a checked
 * database writer for the arms that can change profiles. Credential
 * verification, limiter writes and session refresh use the original context.
 */
export function guardAuthStore<
  Args extends {
    args: {
      type: string
      provider?: string
      account?: { id: string }
      sessionId?: Id<'authSessions'>
      userId?: string
    }
  },
  Result,
>(
  sdk: RegisteredMutation<'internal', Args, Promise<Result>>,
  prepare?: (input: Args) => { store: typeof sdk; input: Args }
): RegisteredMutation<'internal', Args, Promise<Result>> {
  // Convex's registered-function protocol supplies these to the runtime and
  // to convex-test. Reuse them so the SDK's internal argument and return
  // validators continue to declare the entire store union.
  const runtime = sdk as typeof sdk & {
    _handler: (ctx: MutationCtx, input: Args) => Promise<Result>
    exportArgs: () => string
    exportReturns: () => string
  }
  if (
    typeof runtime._handler !== 'function' ||
    typeof runtime.exportArgs !== 'function' ||
    typeof runtime.exportReturns !== 'function'
  ) {
    throw new Error('The authentication store runtime is incompatible.')
  }
  const store = internalMutation(async (ctx, original: Args) => {
    const prepared = prepare?.(original)
    const input = prepared?.input ?? original
    const handler = ((prepared?.store ?? runtime) as typeof runtime)._handler
    const { type, provider } = input.args
    if (type === 'signIn' && input.args.sessionId) {
      await checkIssuance(ctx, input.args.sessionId, input.args.userId)
    }
    if (type === 'refreshSession') {
      const result = await handler(ctx, input)
      await checkRefreshedSession(ctx, result)
      return result
    }
    if (
      type !== 'createAccountFromCredentials' &&
      type !== 'createVerificationCode' &&
      type !== 'verifyCodeAndSignIn' &&
      type !== 'userOAuth'
    ) {
      return handler(ctx, input)
    }
    const reset =
      provider === 'resend-password-reset' &&
      (type === 'createVerificationCode' || type === 'verifyCodeAndSignIn')
    const newPasswordId =
      type === 'createAccountFromCredentials' && provider === 'password'
        ? input.args.account?.id
        : undefined
    return handler(
      { ...ctx, db: checkedWriter(ctx.db, reset, newPasswordId) },
      input
    )
  })
  return Object.assign(store, {
    exportArgs: runtime.exportArgs,
    exportReturns: runtime.exportReturns,
  })
}

// As for the store above, retain the SDK's validators and handler. Translate
// only after the mutation has thrown and rolled back its token rotation.
type SignIn = ReturnType<typeof convexAuth>['signIn']
type SignInRef = ApiFromModules<{ auth: { signIn: SignIn } }>['auth']['signIn']
type SignInArgs = FunctionArgs<SignInRef>
export function guardSignIn(sdk: SignIn): SignIn {
  const runtime = sdk as SignIn & {
    _handler: (
      ctx: ActionCtx,
      input: SignInArgs
    ) => Promise<FunctionReturnType<SignInRef>>
    exportArgs: () => string
    exportReturns: () => string
  }
  if (
    typeof runtime._handler !== 'function' ||
    typeof runtime.exportArgs !== 'function' ||
    typeof runtime.exportReturns !== 'function'
  )
    throw new Error('The authentication action runtime is incompatible.')
  const wrapped = action(async (ctx, input: SignInArgs) => {
    try {
      return await runtime._handler(ctx, input)
    } catch (error) {
      if (
        input.provider === undefined &&
        input.refreshToken &&
        error instanceof ConvexError &&
        error.data === 'SESSION_RETIRED'
      )
        return { tokens: null }
      throw error
    }
  })
  return Object.assign(wrapped, {
    exportArgs: runtime.exportArgs,
    exportReturns: runtime.exportReturns,
  })
}
