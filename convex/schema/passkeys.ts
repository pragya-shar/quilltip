import { defineTable } from 'convex/server'
import { v } from 'convex/values'

// Authentication material only. The original row owns deployment and birth.
const credentialFields = {
  /** base64url, as WebAuthn reports it (`rawId`). */
  credentialId: v.string(),
  /** COSE public key, base64url (for assertion checks). */
  publicKey: v.string(),
  /** The same key as an uncompressed P-256 point, hex (the account's signer). */
  publicKeyRaw: v.string(),
  userHandle: v.string(),
  rpId: v.string(),
  counter: v.number(),
  transports: v.optional(v.array(v.string())),
  /** WebAuthn backup flags: BE (eligible) and BS (backed up). */
  backupEligible: v.boolean(),
  backedUp: v.boolean(),
  aaguid: v.string(),
}

/**
 * Passkeys, their one-use challenges and the sessions they establish.
 * Spread into `convex/schema.ts`.
 */
export const passkeyTables = {
  passkeyChallenges: defineTable({
    purpose: v.union(
      v.literal('register'),
      v.literal('signIn'),
      v.literal('add')
    ),
    /** 32 random bytes, base64url. */
    challenge: v.string(),
    /** The origin the challenge was issued for. */
    origin: v.string(),
    rpId: v.string(),
    /** Registration only: the WebAuthn user id (16 random bytes, base64url). */
    userHandle: v.optional(v.string()),
    /**
     * Registration only: the handle the new account gets, which is also the
     * name its passkey is saved under (`reader_` and five characters).
     */
    username: v.optional(v.string()),
    /**
     * Registration only: the caller key that asked (an HMAC of its network
     * group, `lib/passkey/callerGate`), so the account it makes is counted
     * per caller. Never the address itself.
     */
    caller: v.optional(v.string()),
    /**
     * Registration only: the new account's salt (32 random bytes, hex) and
     * deployer (the sponsor's key), chosen with the challenge so the page
     * that asked knows the account's address while the passkey prompt is
     * open. Only the account this challenge makes uses them (the challenge
     * is used once); the finish refuses an answer that names another
     * address.
     */
    accountSalt: v.optional(v.string()),
    accountDeployer: v.optional(v.string()),
    /** Adding a passkey: the account and the session that asked. */
    userId: v.optional(v.id('users')),
    sessionId: v.optional(v.id('authSessions')),
    issuedAt: v.number(),
    expiresAt: v.number(),
    /** Set on the first use, whatever its outcome. */
    usedAt: v.optional(v.number()),
    outcome: v.optional(v.string()),
  })
    .index('by_expires', ['expiresAt'])
    .index('by_challenge', ['challenge']),

  passkeyCredentials: defineTable({
    userId: v.id('users'),
    ...credentialFields,
    /** Absent on original accounts. Once present, only signer rows are current. */
    convertedGeneration: v.optional(v.number()),
    /**
     * The payment account this passkey controls, or null when the passkey is
     * for sign-in only (the person already had a verified wallet).
     */
    account: v.union(
      v.null(),
      v.object({
        contractId: v.string(),
        /** The address's salt: 32 random bytes, hex. */
        salt: v.string(),
        /** The deployer the address is derived from: the sponsor's key (G…). */
        deployer: v.string(),
        network: v.string(),
        stage: v.union(
          v.literal('pending'),
          v.literal('deploying'),
          v.literal('deployed'),
          v.literal('failed'),
          v.literal('conflict')
        ),
        attempts: v.number(),
        creationTransactionHash: v.optional(v.string()),
        creationLedger: v.optional(v.number()),
        /** What the kit checks the creation against when it reconnects. */
        birthWasmHash: v.optional(v.string()),
        birthConstructorArgsHash: v.optional(v.string()),
        error: v.optional(v.string()),
        /**
         * `failed` with an automatic retry scheduled (`recordFailed`): the
         * deploy is not over yet. Set again at every failure.
         */
        retrying: v.optional(v.boolean()),
        /**
         * `deploying` with no run: a deploy of ours was sent and can still
         * land until this time (ms). Looks at it are scheduled
         * (`passkeyDeploy.look`); they send nothing and are no attempts.
         */
        waitingUntil: v.optional(v.number()),
        /**
         * The check scheduled by an attempt claimed inside a reader's
         * request (`checkInlineDeploy`), so that the attempt can be given
         * back with its check (`giveBackInline`).
         */
        inlineCheck: v.optional(v.id('_scheduled_functions')),
        /**
         * The first attempt of a reader's request was given back once
         * (`giveBackInline`): no request claims this account again, and the
         * scheduled run and its retries own it.
         */
        givenBack: v.optional(v.boolean()),
        /**
         * Addresses this passkey had before a proven conflict gave it a new
         * salt (`passkeyAccountStore.replaceAddress`). Never used again.
         */
        retired: v.optional(
          v.array(
            v.object({
              contractId: v.string(),
              salt: v.string(),
              deployer: v.optional(v.string()),
              reason: v.string(),
              at: v.number(),
            })
          )
        ),
        updatedAt: v.number(),
      })
    ),
    createdAt: v.number(),
    lastUsedAt: v.number(),
    /**
     * Set when the reader turns quick tips off on other devices: a passkey
     * use before this time gives no right to a new device key
     * (`lib/passkey/stopOthers`). Absent: no such stop, every use counts.
     */
    keyUsesFrom: v.optional(v.number()),
  })
    .index('by_credential', ['credentialId'])
    .index('by_user', ['userId'])
    .index('by_deploy_stage', ['account.stage', 'account.updatedAt']),

  // The parent stays in place even when its original key is retired.
  passkeySigners: defineTable({
    parentId: v.id('passkeyCredentials'),
    ...credentialFields,
    state: v.union(v.literal('active'), v.literal('retired')),
    createdAt: v.number(),
    lastUsedAt: v.number(),
  })
    .index('by_parent', ['parentId'])
    .index('by_credential', ['credentialId']),

  // The original signer has no separate row before conversion. Identify
  // the key by its exact credential ID in both representations.
  passkeySessionBindings: defineTable({
    sessionId: v.id('authSessions'),
    userId: v.id('users'),
    parentId: v.id('passkeyCredentials'),
    credentialId: v.string(),
    generation: v.number(),
    verifiedAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_session', ['sessionId'])
    .index('by_signer', ['parentId', 'credentialId'])
    .index('by_expires', ['expiresAt']),

  // A short-lived, single-use permit for the initial token mint only.
  passkeySessionIssuances: defineTable({
    sessionId: v.id('authSessions'),
    bindingId: v.id('passkeySessionBindings'),
    expiresAt: v.number(),
  })
    .index('by_session', ['sessionId'])
    .index('by_expires', ['expiresAt']),
}
