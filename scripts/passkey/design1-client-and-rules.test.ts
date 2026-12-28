import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { Address, Keypair, scValToNative, xdr } from '@stellar/stellar-sdk'
import {
  approveBackupAdd,
  approveBackupExpire,
  approveBackupRemove,
  BACKUP_COPY,
  backupVerificationCode,
} from '../../lib/passkey/backupFlow'
import { VERIFICATION_WORDS } from '../../lib/passkey/backupVerificationCode'
import { createPasskeyBalanceSigner } from '../../lib/balance/passkeySigner'
import { createTurnOnTips } from '../../lib/passkey/turnOnTips'
import {
  articleContentHashHex,
  articleRefHex,
} from '../../convex/lib/chain/ids'
import {
  accountDigest,
  approvePasskeyRequest,
  PasskeyApprovalRefused,
} from '../../lib/passkey/approve'
import { checkEntryToSign } from '../../lib/passkey/entryCheck'
import {
  classifyRules,
  instanceKey,
  onlySurvivorRemains,
  policyKey,
  readRules,
  ruleKey,
  signerKey,
  signerKeyHexFor,
  type AskLedgerEntries,
} from '../../convex/lib/passkey/rules'
import {
  BACKUP_RENT_EXTEND_TO_LEDGERS,
  BACKUP_RENT_MAX_FEE_STROOPS,
  backupRentKeys,
  estimateBackupRentFromUnsignedRemoval,
  payBackupRent,
  runDailyBackupRentBatch,
  type BackupRentServer,
} from '../../convex/lib/passkey/backupRent'
import {
  estimateBackupAddFees,
  estimateBackupRemovalFee,
  submitSignedBackupCall,
  type BackupActionServer,
} from '../../convex/lib/passkey/backupActions'
import {
  BACKUP_ADD_MAX_FEE_STROOPS,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  BACKUP_SIG_EXPIRY_LEDGERS,
  bufferedSignedBackupFee,
  buildPreparedBackupEntry,
  buildSignedAuthEntryForTest,
  estimateBackupFeeFromUnsigned,
  isValidP256PublicKeyHex,
  verifySignedBackupEntry,
} from '../../convex/lib/passkey/backupSponsor'

const PASSPHRASE = 'Test SDF Network ; September 2015'
const ACCOUNT = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE'
const VERIFIER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const TAB = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const TOKEN = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')

// Real P-256 generator G (guaranteed valid uncompressed point on P-256).
const VALID_PUB_1 =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
// 2*G on P-256 (verified point on curve).
const VALID_PUB_2 =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const CRED_1 = 'Y3JlZC0xLWRlc2lnbjEtMTIzNDU2Nzg5MA' // 25 bytes
const CRED_2 = 'Y3JlZC0yLWRlc2lnbjEtMTIzNDU2Nzg5MA' // 25 bytes
const KEY_1_HEX = signerKeyHexFor(VALID_PUB_1, CRED_1)!
const KEY_2_HEX = signerKeyHexFor(VALID_PUB_2, CRED_2)!

const CHAIN = {
  networkPassphrase: PASSPHRASE,
  tabContractId: TAB,
  tokenContractId: TOKEN,
  verifierContractId: VERIFIER,
}

function derSignature(): Uint8Array {
  // Minimal valid DER ECDSA signature: r=1 (32 bytes), s=2 (32 bytes).
  const r = new Uint8Array(32)
  r[31] = 1
  const s = new Uint8Array(32)
  s[31] = 2
  const out = new Uint8Array(2 + 2 + 32 + 2 + 32)
  out[0] = 0x30
  out[1] = 68
  out[2] = 0x02
  out[3] = 32
  out.set(r, 4)
  out[36] = 0x02
  out[37] = 32
  out.set(s, 38)
  return out
}

function base64urlToBytes(s: string): Uint8Array {
  const b64 =
    s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  return Uint8Array.from(Buffer.from(b64, 'base64'))
}

function fakeCredentials(credentialId: string) {
  let lastChallenge: Uint8Array | null = null
  const rawId = base64urlToBytes(credentialId)
  return {
    getLastChallenge: () => lastChallenge,
    credentials: {
      get: vi.fn(async (opts?: CredentialRequestOptions) => {
        const ch = opts?.publicKey?.challenge as Uint8Array
        lastChallenge = new Uint8Array(ch)
        return {
          type: 'public-key',
          id: credentialId,
          rawId: rawId.buffer.slice(
            rawId.byteOffset,
            rawId.byteOffset + rawId.byteLength
          ),
          response: {
            authenticatorData: new Uint8Array(37).fill(1).buffer,
            clientDataJSON: new TextEncoder().encode('{"type":"webauthn.get"}')
              .buffer,
            signature: derSignature().buffer,
          },
        } as unknown as Credential
      }),
    },
  }
}

function makeContractDataXdr(key: xdr.ScVal, val: xdr.ScVal): string {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.fromXDR(Buffer.from([0, 0, 0, 0])),
      contract: new Address(ACCOUNT).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
      val,
    })
  ).toXDR('base64')
}

function makeInstanceXdr(
  wasmHex: string,
  nextId: number,
  count: number
): string {
  const val = xdr.ScVal.scvContractInstance(
    new xdr.ScContractInstance({
      executable: xdr.ContractExecutable.contractExecutableWasm(
        Buffer.from(wasmHex, 'hex')
      ),
      storage: [
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('NextId')]),
          val: xdr.ScVal.scvU32(nextId),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Count')]),
          val: xdr.ScVal.scvU32(count),
        }),
      ],
    })
  )
  return makeContractDataXdr(xdr.ScVal.scvLedgerKeyContractInstance(), val)
}

function makeRuleXdr(rule: {
  id: number
  type:
    | ['Default']
    | ['CallContract', string]
    | ['CreateContract', string]
    | ['CreateContractExternalRef', string, string]
  name: string
  validUntil: number | null
  signerIds: number[]
  policyIds: number[]
}): string {
  const ctVec =
    rule.type[0] === 'Default'
      ? xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Default')])
      : rule.type[0] === 'CallContract'
        ? xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol('CallContract'),
            new Address(rule.type[1]).toScVal(),
          ])
        : rule.type[0] === 'CreateContract'
          ? xdr.ScVal.scvVec([
              xdr.ScVal.scvSymbol('CreateContract'),
              xdr.ScVal.scvBytes(Buffer.from(rule.type[1], 'hex')),
            ])
          : xdr.ScVal.scvVec([
              xdr.ScVal.scvSymbol('CreateContractExternalRef'),
              new Address(rule.type[1]).toScVal(),
              xdr.ScVal.scvString(rule.type[2]),
            ])

  const val = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('context_type'),
      val: ctVec,
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('name'),
      val: xdr.ScVal.scvString(rule.name),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('policy_ids'),
      val: xdr.ScVal.scvVec(rule.policyIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('signer_ids'),
      val: xdr.ScVal.scvVec(rule.signerIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('valid_until'),
      val:
        rule.validUntil === null
          ? xdr.ScVal.scvVoid()
          : xdr.ScVal.scvU32(rule.validUntil),
    }),
  ])
  return makeContractDataXdr(
    xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('ContextRuleData'),
      xdr.ScVal.scvU32(rule.id),
    ]),
    val
  )
}

function makeSignerXdr(
  id: number,
  signer:
    | { kind: 'External'; verifier: string; keyHex: string }
    | { kind: 'Delegated'; address: string }
): string {
  const sVal =
    signer.kind === 'External'
      ? xdr.ScVal.scvVec([
          xdr.ScVal.scvSymbol('External'),
          new Address(signer.verifier).toScVal(),
          xdr.ScVal.scvBytes(Buffer.from(signer.keyHex, 'hex')),
        ])
      : xdr.ScVal.scvVec([
          xdr.ScVal.scvSymbol('Delegated'),
          new Address(signer.address).toScVal(),
        ])
  const val = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('count'),
      val: xdr.ScVal.scvU32(1),
    }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('signer'), val: sVal }),
  ])
  return makeContractDataXdr(
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('SignerData'), xdr.ScVal.scvU32(id)]),
    val
  )
}

function makePolicyXdr(id: number, policyContract: string): string {
  const val = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('count'),
      val: xdr.ScVal.scvU32(1),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('policy'),
      val: new Address(policyContract).toScVal(),
    }),
  ])
  return makeContractDataXdr(
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('PolicyData'), xdr.ScVal.scvU32(id)]),
    val
  )
}

describe('backup passkey client XDR checks, ruleId approvals, and verification code', () => {
  it('accepts exact add_context_rule, remove_context_rule, and update_context_rule_valid_until entries', () => {
    const addB64 = buildPreparedBackupEntry(
      {
        kind: 'backup_add',
        account: ACCOUNT,
        verifierContractId: VERIFIER,
        name: 'Mac Chrome',
        signerKeyHex: KEY_2_HEX,
      },
      { nonce: BigInt(42), signatureExpirationLedger: 1060 }
    )
    const addChecked = checkEntryToSign(
      addB64,
      {
        call: 'add_context_rule',
        name: 'Mac Chrome',
        verifierContractId: VERIFIER,
        signerKey: KEY_2_HEX,
      },
      ACCOUNT,
      CHAIN,
      1060,
      1120
    )
    expect(addChecked.ok).toBe(true)

    const remB64 = buildPreparedBackupEntry(
      { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
      { nonce: BigInt(43), signatureExpirationLedger: 1060 }
    )
    expect(
      checkEntryToSign(
        remB64,
        { call: 'remove_context_rule', ruleId: 0 },
        ACCOUNT,
        CHAIN,
        1060,
        1120
      ).ok
    ).toBe(true)

    const expB64 = buildPreparedBackupEntry(
      {
        kind: 'backup_expire',
        account: ACCOUNT,
        targetRuleId: 2,
        targetValidUntil: 1036,
      },
      { nonce: BigInt(44), signatureExpirationLedger: 1060 }
    )
    expect(
      checkEntryToSign(
        expB64,
        {
          call: 'update_context_rule_valid_until',
          ruleId: 2,
          validUntil: 1036,
        },
        ACCOUNT,
        CHAIN,
        1060,
        1120
      ).ok
    ).toBe(true)
  })

  it('refuses forbidden W calls (remove_signer), non-empty policy maps, and void valid_until', () => {
    // Forbidden remove_signer call on account contract
    const removeSignerEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(ACCOUNT).toScAddress(),
          nonce: xdr.Int64.fromString('99'),
          signatureExpirationLedger: 1060,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(ACCOUNT).toScAddress(),
              functionName: 'remove_signer',
              args: [xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(1)],
            })
          ),
        subInvocations: [],
      }),
    }).toXDR('base64')
    expect(
      checkEntryToSign(
        removeSignerEntry,
        { call: 'remove_context_rule', ruleId: 0 },
        ACCOUNT,
        CHAIN,
        1060,
        1120
      )
    ).toEqual({ ok: false, code: 'ENTRY_FUNCTION' })

    // add_context_rule with a non-empty policy map is rejected at parse time.
    const policyMapEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(ACCOUNT).toScAddress(),
          nonce: xdr.Int64.fromString('100'),
          signatureExpirationLedger: 1060,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(ACCOUNT).toScAddress(),
              functionName: 'add_context_rule',
              args: [
                xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Default')]),
                xdr.ScVal.scvString('Mac'),
                xdr.ScVal.scvVoid(),
                xdr.ScVal.scvVec([
                  xdr.ScVal.scvVec([
                    xdr.ScVal.scvSymbol('External'),
                    new Address(VERIFIER).toScVal(),
                    xdr.ScVal.scvBytes(Buffer.from(KEY_2_HEX, 'hex')),
                  ]),
                ]),
                xdr.ScVal.scvMap([
                  new xdr.ScMapEntry({
                    key: new Address(TAB).toScVal(),
                    val: xdr.ScVal.scvVoid(),
                  }),
                ]),
              ],
            })
          ),
        subInvocations: [],
      }),
    }).toXDR('base64')
    expect(
      checkEntryToSign(
        policyMapEntry,
        {
          call: 'add_context_rule',
          name: 'Mac',
          verifierContractId: VERIFIER,
          signerKey: KEY_2_HEX,
        },
        ACCOUNT,
        CHAIN,
        1060,
        1120
      )
    ).toEqual({ ok: false, code: 'ENTRY_ARGUMENTS' })

    // update_context_rule_valid_until with void (clearing expiry) is refused.
    const clearExpiryEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(ACCOUNT).toScAddress(),
          nonce: xdr.Int64.fromString('101'),
          signatureExpirationLedger: 1060,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(ACCOUNT).toScAddress(),
              functionName: 'update_context_rule_valid_until',
              args: [xdr.ScVal.scvU32(2), xdr.ScVal.scvVoid()],
            })
          ),
        subInvocations: [],
      }),
    }).toXDR('base64')
    expect(
      checkEntryToSign(
        clearExpiryEntry,
        {
          call: 'update_context_rule_valid_until',
          ruleId: 2,
          validUntil: 1036,
        },
        ACCOUNT,
        CHAIN,
        1060,
        1120
      )
    ).toEqual({ ok: false, code: 'ENTRY_ARGUMENTS' })
  })

  it('signs under a non-zero ruleId (3), refuses self-removal on client, and passes server exact-expiry verification', async () => {
    const now = 1_700_000_000_000
    const ledger = 1_000
    const sigExp = ledger + BACKUP_SIG_EXPIRY_LEDGERS
    const remB64 = buildPreparedBackupEntry(
      { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
      { nonce: BigInt(777), signatureExpirationLedger: sigExp }
    )
    const fake = fakeCredentials(CRED_2)
    const req = {
      requestId: 'req-1',
      clock: { sequence: ledger, closedAt: Math.floor(now / 1000) },
      maxTime: Math.floor(now / 1000) + 180,
      payload: {
        kind: 'auth' as const,
        entries: [{ b64: remB64, contexts: 1, expiration: sigExp }],
      },
    }
    const ctx = {
      account: ACCOUNT,
      credentialId: CRED_2,
      publicKey: VALID_PUB_2,
      ruleId: 3,
      chain: CHAIN,
      ledger: () => ({ sequence: ledger, readAt: now }),
      credentials: fake.credentials,
      now: () => now,
    }

    const signed = await approveBackupRemove(ctx, req, 0)
    expect(signed.kind).toBe('auth')
    if (signed.kind !== 'auth') return
    // Verify challenge used ruleId [3] and server verifier accepts exact match.
    const checked = checkEntryToSign(
      remB64,
      { call: 'remove_context_rule', ruleId: 0 },
      ACCOUNT,
      CHAIN,
      sigExp,
      ledger + 120
    )
    expect(checked.ok).toBe(true)
    if (checked.ok) {
      expect(Buffer.from(fake.getLastChallenge()!).toString('hex')).toBe(
        Buffer.from(accountDigest(ACCOUNT, [3], checked.digest)).toString('hex')
      )
    }
    expect(() =>
      verifySignedBackupEntry({
        preparedEntryB64: remB64,
        signedEntryB64: signed.signedEntries[0]!,
        expectedAccount: ACCOUNT,
        expectedNonce: '777',
        expectedSignatureExpirationLedger: sigExp,
        approverRuleId: 3,
        verifierContractId: VERIFIER,
        approverSignerKeyHex: KEY_2_HEX,
      })
    ).not.toThrow()

    // Server refuses altered signatureExpirationLedger.
    const tamperedExp = buildSignedAuthEntryForTest({
      preparedEntryB64: remB64,
      ruleId: 3,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_2_HEX,
      signatureExpirationLedger: sigExp + 1,
    })
    expect(() =>
      verifySignedBackupEntry({
        preparedEntryB64: remB64,
        signedEntryB64: tamperedExp,
        expectedAccount: ACCOUNT,
        expectedNonce: '777',
        expectedSignatureExpirationLedger: sigExp,
        approverRuleId: 3,
        verifierContractId: VERIFIER,
        approverSignerKeyHex: KEY_2_HEX,
      })
    ).toThrow()

    // Client refuses self-removal (ruleId 3 removing rule 3) and self-expiry.
    const selfRemB64 = buildPreparedBackupEntry(
      { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 3 },
      { nonce: BigInt(778), signatureExpirationLedger: sigExp }
    )
    await expect(
      approveBackupRemove(
        ctx,
        {
          ...req,
          payload: {
            kind: 'auth',
            entries: [{ b64: selfRemB64, contexts: 1, expiration: sigExp }],
          },
        },
        3
      )
    ).rejects.toBeInstanceOf(PasskeyApprovalRefused)

    const selfExpB64 = buildPreparedBackupEntry(
      {
        kind: 'backup_expire',
        account: ACCOUNT,
        targetRuleId: 3,
        targetValidUntil: ledger + 36,
      },
      { nonce: BigInt(779), signatureExpirationLedger: sigExp }
    )
    await expect(
      approveBackupExpire(
        ctx,
        {
          ...req,
          payload: {
            kind: 'auth',
            entries: [{ b64: selfExpB64, contexts: 1, expiration: sigExp }],
          },
        },
        { ruleId: 3, validUntil: ledger + 36 }
      )
    ).rejects.toBeInstanceOf(PasskeyApprovalRefused)

    // approveBackupAdd works under ruleId 3 too.
    const addB64 = buildPreparedBackupEntry(
      {
        kind: 'backup_add',
        account: ACCOUNT,
        verifierContractId: VERIFIER,
        name: 'Device 3',
        signerKeyHex: KEY_1_HEX,
      },
      { nonce: BigInt(780), signatureExpirationLedger: sigExp }
    )
    const addSigned = await approveBackupAdd(
      ctx,
      {
        ...req,
        payload: {
          kind: 'auth',
          entries: [{ b64: addB64, contexts: 1, expiration: sigExp }],
        },
      },
      { name: 'Device 3', signerKey: KEY_1_HEX }
    )
    expect(addSigned.kind).toBe('auth')
    if (addSigned.kind === 'auth')
      expect(addSigned.signedEntries).toHaveLength(1)

    // 2-approval deposit tree gets [3, 3] in context_rule_ids.
    const depositEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(ACCOUNT).toScAddress(),
          nonce: xdr.Int64.fromString('781'),
          signatureExpirationLedger: sigExp,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(TAB).toScAddress(),
              functionName: 'deposit',
              args: [
                new Address(ACCOUNT).toScVal(),
                xdr.ScVal.scvI128(
                  new xdr.Int128Parts({
                    hi: xdr.Int64.fromString('0'),
                    lo: xdr.Uint64.fromString('1000'),
                  })
                ),
              ],
            })
          ),
        subInvocations: [
          new xdr.SorobanAuthorizedInvocation({
            function:
              xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                new xdr.InvokeContractArgs({
                  contractAddress: new Address(TOKEN).toScAddress(),
                  functionName: 'transfer',
                  args: [
                    new Address(ACCOUNT).toScVal(),
                    new Address(TAB).toScVal(),
                    xdr.ScVal.scvI128(
                      new xdr.Int128Parts({
                        hi: xdr.Int64.fromString('0'),
                        lo: xdr.Uint64.fromString('1000'),
                      })
                    ),
                  ],
                })
              ),
            subInvocations: [],
          }),
        ],
      }),
    }).toXDR('base64')
    const depSigned = await approvePasskeyRequest(
      { ...ctx, expected: { call: 'deposit', amount: BigInt(1000) } },
      {
        ...req,
        payload: {
          kind: 'auth',
          entries: [{ b64: depositEntry, contexts: 2, expiration: sigExp }],
        },
      }
    )
    expect(depSigned.kind).toBe('auth')
    if (depSigned.kind !== 'auth') return
    const parsedDep = xdr.SorobanAuthorizationEntry.fromXDR(
      depSigned.signedEntries[0]!,
      'base64'
    )
    const depCred = parsedDep.credentials as unknown as {
      value: { signature: xdr.ScVal }
    }
    const depPayload = scValToNative(depCred.value.signature) as {
      context_rule_ids: number[]
    }
    expect(depPayload.context_rule_ids.map(Number)).toEqual([3, 3])
  })

  it('computes deterministic 6-word verification code, validates P-256 points, and exposes required copy', () => {
    const base = {
      enrollmentId: 'enr_1',
      network: PASSPHRASE,
      account: ACCOUNT,
      rpId: 'quilltip.org',
      credentialId: CRED_2,
      publicKeyRaw: VALID_PUB_2,
    }
    const code = backupVerificationCode(base)
    expect(code.split(' ')).toHaveLength(6)
    expect(backupVerificationCode(base)).toBe(code)
    expect(backupVerificationCode({ ...base, rpId: 'evil.test' })).not.toBe(
      code
    )
    expect(backupVerificationCode({ ...base, credentialId: CRED_1 })).not.toBe(
      code
    )
    expect(isValidP256PublicKeyHex(VALID_PUB_1)).toBe(true)
    expect(isValidP256PublicKeyHex(VALID_PUB_2)).toBe(true)
    // Flip last hex digit -> off curve
    expect(isValidP256PublicKeyHex(VALID_PUB_1.slice(0, -1) + '6')).toBe(false)
    expect(BACKUP_COPY.differentStore).toMatch(
      /different device or in a different password manager/i
    )
    expect(BACKUP_COPY.fullControl).not.toMatch(/withdraw/i)
    expect(BACKUP_COPY.fullControl).toMatch(/unlocked lost device/i)
    expect(BACKUP_COPY.rulesScanLimit).toMatch(/more than 1,000/i)
    expect(BACKUP_COPY.rulesScanLimit).not.toMatch(/move your funds/i)
    expect(BACKUP_COPY.archivedRule).toMatch(/archived on the network/i)
    expect(BACKUP_COPY.archivedRule).not.toMatch(/move to a new account/i)
  })
})

describe('complete rule reader and safe-rule classifier', () => {
  it('reads gapped multi-page rules with signers & policies and detects all four F traps + ended rules', async () => {
    const ledger = 5_000
    const map = new Map<string, string>([
      [instanceKey(ACCOUNT), makeInstanceXdr(WASM_HASH, 7, 5)],
      // Rule 0: healthy K1
      [
        ruleKey(ACCOUNT, 0),
        makeRuleXdr({
          id: 0,
          type: ['Default'],
          name: 'K1',
          validUntil: null,
          signerIds: [1],
          policyIds: [],
        }),
      ],
      // Rule 2: CallContract(account) trap
      [
        ruleKey(ACCOUNT, 2),
        makeRuleXdr({
          id: 2,
          type: ['CallContract', ACCOUNT],
          name: 'RogueAdmin',
          validUntil: null,
          signerIds: [2],
          policyIds: [],
        }),
      ],
      // Rule 3: Policy-only 0-signer trap
      [
        ruleKey(ACCOUNT, 3),
        makeRuleXdr({
          id: 3,
          type: ['Default'],
          name: 'PolicyOnly',
          validUntil: null,
          signerIds: [],
          policyIds: [1],
        }),
      ],
      // Rule 5: Policy-guarded rule already ended (validUntil < ledger)
      [
        ruleKey(ACCOUNT, 5),
        makeRuleXdr({
          id: 5,
          type: ['Default'],
          name: 'EndedHostile',
          validUntil: ledger - 1,
          signerIds: [2],
          policyIds: [2],
        }),
      ],
      // Rule 6: CreateContractExternalRef rule (4th rule type)
      [
        ruleKey(ACCOUNT, 6),
        makeRuleXdr({
          id: 6,
          type: ['CreateContractExternalRef', TAB, 'ext'],
          name: 'ExtRef',
          validUntil: ledger, // AT ledger -> still active (strict <)!
          signerIds: [2],
          policyIds: [],
        }),
      ],
      [
        signerKey(ACCOUNT, 1),
        makeSignerXdr(1, {
          kind: 'External',
          verifier: VERIFIER,
          keyHex: KEY_1_HEX,
        }),
      ],
      [
        signerKey(ACCOUNT, 2),
        makeSignerXdr(2, {
          kind: 'Delegated',
          address: Keypair.random().publicKey(),
        }),
      ],
      [policyKey(ACCOUNT, 1), makePolicyXdr(1, TAB)],
      [policyKey(ACCOUNT, 2), makePolicyXdr(2, TOKEN)],
    ])
    const ask: AskLedgerEntries = async (keys) => ({
      latestLedger: ledger,
      entries: keys
        .filter((k) => map.has(k))
        .map((k) => ({ key: k, xdr: map.get(k)! })),
    })

    // Small page=3 exercises multi-page rule + signer + policy reads.
    const reading = await readRules(ask, ACCOUNT, { page: 3 })
    expect(reading.state).toBe('complete')
    if (reading.state !== 'complete') return
    expect(reading.rules.map((r) => r.id)).toEqual([0, 2, 3, 5, 6])

    const cls = classifyRules(reading, {
      expectedWasmHash: WASM_HASH,
      verifierContractId: VERIFIER,
      knownSigners: [{ credentialId: CRED_1, publicKeyRaw: VALID_PUB_1 }],
    })
    expect(cls.wasmMatches).toBe(true)
    expect(cls.healthy.map((h) => h.rule.id)).toEqual([0])
    expect(cls.ended.map((r) => r.id)).toEqual([5])
    // Rules 2 (CallContract(W)), 3 (policy-only), 6 (CreateContractExternalRef at validUntil === ledger) all caught!
    expect(cls.unknownActive.map((r) => r.id)).toEqual([2, 3, 6])
    expect(onlySurvivorRemains(reading, cls, CRED_1, 7)).toBe(false)

    // Once only healthy rule 0 + ended rule 5 remain (Count=2!), onlySurvivorRemains is TRUE!
    const finalMap = new Map<string, string>([
      [instanceKey(ACCOUNT), makeInstanceXdr(WASM_HASH, 7, 2)],
      [ruleKey(ACCOUNT, 0), map.get(ruleKey(ACCOUNT, 0))!],
      [ruleKey(ACCOUNT, 5), map.get(ruleKey(ACCOUNT, 5))!],
      [signerKey(ACCOUNT, 1), map.get(signerKey(ACCOUNT, 1))!],
      [signerKey(ACCOUNT, 2), map.get(signerKey(ACCOUNT, 2))!],
      [policyKey(ACCOUNT, 2), map.get(policyKey(ACCOUNT, 2))!],
    ])
    const finalRead = await readRules(
      async (keys) => ({
        latestLedger: ledger,
        entries: keys
          .filter((k) => finalMap.has(k))
          .map((k) => ({ key: k, xdr: finalMap.get(k)! })),
      }),
      ACCOUNT,
      { page: 3 }
    )
    expect(finalRead.state).toBe('complete')
    if (finalRead.state !== 'complete') return
    const finalCls = classifyRules(finalRead, {
      expectedWasmHash: WASM_HASH,
      verifierContractId: VERIFIER,
      knownSigners: [{ credentialId: CRED_1, publicKeyRaw: VALID_PUB_1 }],
    })
    expect(onlySurvivorRemains(finalRead, finalCls, CRED_1, 7)).toBe(true)
    expect(onlySurvivorRemains(finalRead, finalCls, CRED_1, 6)).toBe(false)
  })

  it('fails closed on missing rule (found < Count), missing SignerData, too-many (>1000), and mid-read movement', async () => {
    const ledger = 5_000
    // Missing rule (archived): Count=2, only 1 rule returned.
    const missingRuleMap = new Map<string, string>([
      [instanceKey(ACCOUNT), makeInstanceXdr(WASM_HASH, 2, 2)],
      [
        ruleKey(ACCOUNT, 0),
        makeRuleXdr({
          id: 0,
          type: ['Default'],
          name: 'K1',
          validUntil: null,
          signerIds: [1],
          policyIds: [],
        }),
      ],
    ])
    const r1 = await readRules(
      async (keys) => ({
        latestLedger: ledger,
        entries: keys
          .filter((k) => missingRuleMap.has(k))
          .map((k) => ({ key: k, xdr: missingRuleMap.get(k)! })),
      }),
      ACCOUNT
    )
    expect(r1.state).toBe('incomplete')

    // Missing SignerData (archived signer entry): Count=1, rule 0 present, SignerData(1) missing.
    const missingSignerMap = new Map<string, string>([
      [instanceKey(ACCOUNT), makeInstanceXdr(WASM_HASH, 1, 1)],
      [
        ruleKey(ACCOUNT, 0),
        makeRuleXdr({
          id: 0,
          type: ['Default'],
          name: 'K1',
          validUntil: null,
          signerIds: [1],
          policyIds: [],
        }),
      ],
    ])
    const r2 = await readRules(
      async (keys) => ({
        latestLedger: ledger,
        entries: keys
          .filter((k) => missingSignerMap.has(k))
          .map((k) => ({ key: k, xdr: missingSignerMap.get(k)! })),
      }),
      ACCOUNT
    )
    expect(r2).toMatchObject({ state: 'incomplete', missingSigners: [1] })

    // NextId > 1000 -> too-many
    const tooManyMap = new Map<string, string>([
      [instanceKey(ACCOUNT), makeInstanceXdr(WASM_HASH, 1_001, 1)],
    ])
    const r3 = await readRules(
      async (keys) => ({
        latestLedger: ledger,
        entries: keys
          .filter((k) => tooManyMap.has(k))
          .map((k) => ({ key: k, xdr: tooManyMap.get(k)! })),
      }),
      ACCOUNT
    )
    expect(r3).toEqual({ state: 'too-many', next: 1_001 })

    // Instance moves between page 1 and page 2 on every attempt -> moved.
    let call = 0
    const r4 = await readRules(
      async (keys) => {
        call += 1
        return {
          latestLedger: ledger + call,
          entries: [
            {
              key: instanceKey(ACCOUNT),
              xdr: makeInstanceXdr(WASM_HASH, 5 + call, 1),
            },
          ].filter((e) => keys.includes(e.key)),
        }
      },
      ACCOUNT,
      { page: 3, tries: 2 }
    )
    expect(r4).toEqual({ state: 'moved' })
  })

  it('F #2, #3, #4 & Gap #4: 256 unique verification words, hex-encoded bytes in rule.of, first-page ledger preserved across pages, and ruleId threaded through ordinary signers', async () => {
    // F #2: exactly 256 unique words and zero missing words across 5,000 samples.
    expect(VERIFICATION_WORDS).toHaveLength(256)
    expect(new Set(VERIFICATION_WORDS).size).toBe(256)
    let missing = 0
    for (let i = 0; i < 5_000; i++) {
      const code = backupVerificationCode({
        enrollmentId: createHash('sha256').update(String(i)).digest('hex'),
        network: PASSPHRASE,
        account: ACCOUNT,
        rpId: 'quilltip.org',
        credentialId: CRED_2,
        publicKeyRaw: VALID_PUB_2,
      })
      if (code.split(' ').filter(Boolean).length !== 6) missing++
    }
    expect(missing).toBe(0)
    expect(BACKUP_COPY.replaceFeeOverCap).toMatch(
      /nothing changed.*both passkeys still work/i
    )
    expect(BACKUP_COPY.lostFeeOverCap).toMatch(/lost passkey still works/i)

    // F #3: CreateContract(bytes32) and non-UTF-8 CreateContractExternalRef(addr, bytes)
    // decode `of` strictly as Convex-safe strings (never raw Uint8Array/Buffer).
    const hashHex = '07'.repeat(32)
    const nonUtf8ExtRefVal = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('context_type'),
        val: xdr.ScVal.scvVec([
          xdr.ScVal.scvSymbol('CreateContractExternalRef'),
          new Address(TAB).toScVal(),
          xdr.ScVal.scvBytes(Buffer.from([0xff, 0xfe, 0x01])),
        ]),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('name'),
        val: xdr.ScVal.scvBytes(Buffer.from([0xfe, 0xed])),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('policy_ids'),
        val: xdr.ScVal.scvVec([]),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signer_ids'),
        val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(1)]),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('valid_until'),
        val: xdr.ScVal.scvU32(54),
      }),
    ])
    const bytesMap = new Map<string, string>([
      [instanceKey(ACCOUNT), makeInstanceXdr(WASM_HASH, 3, 3)],
      [
        ruleKey(ACCOUNT, 0),
        makeRuleXdr({
          id: 0,
          type: ['Default'],
          name: 'K1',
          validUntil: null,
          signerIds: [1],
          policyIds: [],
        }),
      ],
      [
        ruleKey(ACCOUNT, 1),
        makeRuleXdr({
          id: 1,
          type: ['CreateContract', hashHex],
          name: 'MakeContract',
          validUntil: null,
          signerIds: [1],
          policyIds: [],
        }),
      ],
      [
        ruleKey(ACCOUNT, 2),
        makeContractDataXdr(
          xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol('ContextRuleData'),
            xdr.ScVal.scvU32(2),
          ]),
          nonUtf8ExtRefVal
        ),
      ],
      [
        signerKey(ACCOUNT, 1),
        makeSignerXdr(1, {
          kind: 'External',
          verifier: VERIFIER,
          keyHex: KEY_1_HEX,
        }),
      ],
    ])

    // F #4: Page 1 answers at ledger 40 (rule 2 valid_until=54 is ACTIVE);
    // subsequent page/signer reads answer at ledger 56 (after 54). readRules
    // MUST keep the first page's ledger (40) so rule 2 is NOT misclassified ended!
    let pageCalls = 0
    const raced = await readRules(
      async (keys) => {
        pageCalls += 1
        return {
          latestLedger: pageCalls === 1 ? 40 : 56,
          entries: keys
            .filter((k) => bytesMap.has(k))
            .map((k) => ({ key: k, xdr: bytesMap.get(k)! })),
        }
      },
      ACCOUNT,
      { page: 3 }
    )
    expect(raced.state).toBe('complete')
    if (raced.state !== 'complete') return
    expect(raced.ledger).toBe(40)
    const ccRule = raced.rules.find((r) => r.id === 1)!
    expect(ccRule.type).toBe('CreateContract')
    expect(ccRule.of).toEqual([hashHex])
    expect(ccRule.of.every((x) => typeof x === 'string')).toBe(true)
    const extRule = raced.rules.find((r) => r.id === 2)!
    expect(extRule.type).toBe('CreateContractExternalRef')
    expect(extRule.of).toEqual([TAB, 'fffe01'])
    expect(typeof extRule.name).toBe('string')
    const racedCls = classifyRules(raced, {
      expectedWasmHash: WASM_HASH,
      verifierContractId: VERIFIER,
      knownSigners: [{ credentialId: CRED_1, publicKeyRaw: VALID_PUB_1 }],
    })
    expect(racedCls.ended).toHaveLength(0)
    expect(racedCls.unknownActive.map((r) => r.id)).toEqual([1, 2])
    expect(onlySurvivorRemains(raced, racedCls, CRED_1)).toBe(false)

    // F's measured unsigned simulation factors & 1.5x signed margin capped at ceiling.
    expect(estimateBackupFeeFromUnsigned('backup_add', BigInt(180_000))).toBe(
      BigInt(360_000)
    )
    expect(
      estimateBackupFeeFromUnsigned('backup_remove', BigInt(100_000))
    ).toBe(BigInt(300_000))
    expect(bufferedSignedBackupFee('backup_remove', BigInt(200_000))).toBe(
      BigInt(300_000)
    )
    expect(bufferedSignedBackupFee('backup_remove', BigInt(9_000_000))).toBe(
      BACKUP_RECOVERY_MAX_FEE_STROOPS
    )
    expect(bufferedSignedBackupFee('backup_add', BigInt(1_800_000))).toBe(
      BACKUP_ADD_MAX_FEE_STROOPS
    )
    expect(() =>
      bufferedSignedBackupFee(
        'backup_remove',
        BACKUP_RECOVERY_MAX_FEE_STROOPS + BigInt(1)
      )
    ).toThrow(/Nothing changed, and both passkeys still work/i)

    // F Gap #4: createPasskeyBalanceSigner and createTurnOnTips thread K2's ruleId (3).
    const nowMs = 1_750_000_000_000
    const sigExp = 1_060
    const { credentials } = fakeCredentials(CRED_2)
    const revokeEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(ACCOUNT).toScAddress(),
          nonce: xdr.Int64.fromString('801'),
          signatureExpirationLedger: sigExp,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(TAB).toScAddress(),
              functionName: 'revoke_key',
              args: [new Address(ACCOUNT).toScVal(), xdr.ScVal.scvU32(1)],
            })
          ),
        subInvocations: [],
      }),
    }).toXDR('base64')
    const balSigner = createPasskeyBalanceSigner({
      account: ACCOUNT,
      credentialId: CRED_2,
      publicKey: VALID_PUB_2,
      ruleId: 3,
      chain: CHAIN,
      expected: { call: 'revoke_key', keyId: 1 },
      ledger: () => ({ sequence: 1_000, readAt: nowMs }),
      credentials,
      now: () => nowMs,
    })
    const balSigned = await balSigner.approve({
      requestId: 'req-bal-r3',
      call: 'revoke_key',
      contractId: TAB,
      amount: '0',
      key: null,
      fee: { stroops: '100000', paidBy: 'quilltip' },
      clock: { sequence: 1_000, closedAt: Math.floor(nowMs / 1000) },
      maxTime: Math.floor(nowMs / 1000) + 120,
      payload: {
        kind: 'auth',
        entries: [{ b64: revokeEntry, contexts: 1, expiration: sigExp }],
      },
    })
    expect(balSigned.kind).toBe('auth')
    if (balSigned.kind === 'auth') {
      const parsed = xdr.SorobanAuthorizationEntry.fromXDR(
        balSigned.signedEntries[0]!,
        'base64'
      )
      const cred = parsed.credentials as unknown as {
        value: { signature: xdr.ScVal }
      }
      const p = scValToNative(cred.value.signature) as {
        context_rule_ids: number[]
      }
      expect(p.context_rule_ids.map(Number)).toEqual([3])
    }

    const coreContractId = TAB // valid C... contract id
    const article = {
      id: 'art-r3',
      authorId: 'usr-1',
      title: 'Test article',
      content: { type: 'doc', content: [] },
      contentVersion: 1,
    }
    const contentHash = await articleContentHashHex({
      articleId: article.id,
      authorId: article.authorId,
      title: article.title,
      content: article.content,
      contentVersion: article.contentVersion,
    })
    const articleRef = await articleRefHex(article.id)
    const regEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(ACCOUNT).toScAddress(),
          nonce: xdr.Int64.fromString('802'),
          signatureExpirationLedger: sigExp,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(coreContractId).toScAddress(),
              functionName: 'register_article',
              args: [
                new Address(ACCOUNT).toScVal(),
                xdr.ScVal.scvBytes(Buffer.from(articleRef, 'hex')),
                xdr.ScVal.scvBytes(Buffer.from(contentHash, 'hex')),
                xdr.ScVal.scvVoid(),
                xdr.ScVal.scvVec([]),
              ],
            })
          ),
        subInvocations: [],
      }),
    }).toXDR('base64')
    let submittedEntry: string | null = null
    const tips = createTurnOnTips({
      account: {
        address: ACCOUNT,
        credentialId: CRED_2,
        publicKey: VALID_PUB_2,
        ruleId: 3,
      },
      chain: { ...CHAIN, coreContractId },
      server: {
        prepare: async () => ({
          requestId: 'req-reg-r3',
          articleId: article.id,
          contentVersion: article.contentVersion,
          articleRef,
          contentHash,
          arweaveId: null,
          clock: { sequence: 1_000, closedAt: Math.floor(nowMs / 1000) },
          maxTime: Math.floor(nowMs / 1000) + 120,
          entry: { b64: regEntry, contexts: 1, expiration: sigExp },
        }),
        submit: async ({ signedEntry }) => {
          submittedEntry = signedEntry
        },
      },
      ledger: () => ({ sequence: 1_000, readAt: nowMs }),
      credentials,
      now: () => nowMs,
      canPrompt: () => true,
      log: () => {},
    })
    tips.show(article)
    tips.retry()
    await vi.waitFor(() => expect(submittedEntry).not.toBeNull())
    const regParsed = xdr.SorobanAuthorizationEntry.fromXDR(
      submittedEntry!,
      'base64'
    )
    const regCred = regParsed.credentials as unknown as {
      value: { signature: xdr.ScVal }
    }
    const regPayload = scValToNative(regCred.value.signature) as {
      context_rule_ids: number[]
    }
    expect(regPayload.context_rule_ids.map(Number)).toEqual([3])
    tips.dispose()
  })

  it('selects 5/3 rent entries using signerIds[0], verifies liveUntil, auto-restores skipped entries, enforces 10M cap pre-send, handles TRY_AGAIN_LATER without polling or booking fee, and makes 0 calls on an empty batch', async () => {
    // Pre-passkey ×17 estimate
    expect(estimateBackupRentFromUnsignedRemoval(BigInt(10_000))).toBe(
      BigInt(170_000)
    )

    // 2 active healthy keys with distinct signerIds (7 and 12, != ruleIds 0 and 4) -> 5 keys!
    const twoKeyReading = {
      state: 'complete' as const,
      ledger: 5_000,
      next: 6,
      count: 3,
      wasm: WASM_HASH,
      rules: [
        {
          id: 0,
          type: 'Default',
          of: [],
          name: 'K1',
          validUntil: null,
          signerIds: [7],
          policyIds: [],
          signers: [
            {
              kind: 'External' as const,
              verifier: VERIFIER,
              keyHex: KEY_1_HEX,
            },
          ],
          policies: [],
        },
        {
          id: 4,
          type: 'Default',
          of: [],
          name: 'K2',
          validUntil: null,
          signerIds: [12],
          policyIds: [],
          signers: [
            {
              kind: 'External' as const,
              verifier: VERIFIER,
              keyHex: KEY_2_HEX,
            },
          ],
          policies: [],
        },
        // Ended policy rule (validUntil < ledger) must not be in rent footprint.
        {
          id: 5,
          type: 'Default',
          of: [],
          name: 'Ended',
          validUntil: 4_999,
          signerIds: [99],
          policyIds: [1],
          signers: [{ kind: 'Delegated' as const, address: TAB }],
          policies: [TOKEN],
        },
      ],
    }
    const fiveKeys = backupRentKeys({
      account: ACCOUNT,
      reading: twoKeyReading,
      expectedWasmHash: WASM_HASH,
      verifierContractId: VERIFIER,
      knownSigners: [
        { credentialId: CRED_1, publicKeyRaw: VALID_PUB_1 },
        { credentialId: CRED_2, publicKeyRaw: VALID_PUB_2 },
      ],
    })
    expect(fiveKeys.ok).toBe(true)
    if (!fiveKeys.ok) return
    expect(fiveKeys.keys).toEqual([
      instanceKey(ACCOUNT),
      ruleKey(ACCOUNT, 0),
      signerKey(ACCOUNT, 7),
      ruleKey(ACCOUNT, 4),
      signerKey(ACCOUNT, 12),
    ])

    // After K1 is removed (or ended), only survivor K2's 3 entries are included.
    const survivorOnlyReading = {
      ...twoKeyReading,
      count: 2,
      rules: [twoKeyReading.rules[1]!, twoKeyReading.rules[2]!],
    }
    const threeKeys = backupRentKeys({
      account: ACCOUNT,
      reading: survivorOnlyReading,
      expectedWasmHash: WASM_HASH,
      verifierContractId: VERIFIER,
      knownSigners: [{ credentialId: CRED_2, publicKeyRaw: VALID_PUB_2 }],
    })
    expect(threeKeys.ok).toBe(true)
    if (!threeKeys.ok) return
    expect(threeKeys.keys).toEqual([
      instanceKey(ACCOUNT),
      ruleKey(ACCOUNT, 4),
      signerKey(ACCOUNT, 12),
    ])

    // Build a realistic fake RPC server to exercise payBackupRent paths.
    const sponsor = Keypair.random()
    const makeAccount = () =>
      ({
        accountId: () => sponsor.publicKey(),
        sequenceNumber: () => '100',
        incrementSequenceNumber: () => {},
      }) as unknown as Awaited<ReturnType<BackupRentServer['getAccount']>>
    const { SorobanDataBuilder } = await import('@stellar/stellar-sdk')

    // Fee over 10M cap refused before signing/sending (0 sendTransaction calls).
    let sentCount = 0
    const capServer: BackupRentServer = {
      getAccount: async () => makeAccount(),
      getLedgerEntries: async () => ({ latestLedger: 5_000, entries: [] }),
      simulateTransaction: async () =>
        ({
          transactionData: new SorobanDataBuilder()
            .setReadOnly(
              fiveKeys.keys.map((k) => xdr.LedgerKey.fromXDR(k, 'base64'))
            )
            .setResourceFee(BACKUP_RENT_MAX_FEE_STROOPS + BigInt(1)),
          latestLedger: 5_000,
        }) as unknown as Awaited<
          ReturnType<BackupRentServer['simulateTransaction']>
        >,
      sendTransaction: async () => {
        sentCount++
        throw new Error('must not send over cap')
      },
      getTransaction: async () => {
        throw new Error('must not poll')
      },
    }
    const overCapRes = await payBackupRent(
      { server: capServer, passphrase: PASSPHRASE, sponsor, pollMs: 1 },
      { keys: fiveKeys.keys }
    )
    expect(overCapRes).toMatchObject({
      ok: false,
      stage: 'cap',
      code: 'BACKUP_FEE_OVER_CAP',
      feeStroops: '0',
    })
    expect(sentCount).toBe(0)

    // ExtendFootprintTTL returns SUCCESS, but 1 of the 5 entries had run out
    // (liveUntilLedgerSeq missing). Verify autoRestore:false catches it, then
    // verify autoRestore:true restores, extends, and re-reads all 5 entries.
    const makeFakeServer = (expiredOnce: boolean) => {
      const opsSent: string[] = []
      let restored = !expiredOnce
      const server: BackupRentServer = {
        getAccount: async () => makeAccount(),
        simulateTransaction: async (tx) => {
          const opType = tx.operations[0]?.type
          const xdrKeys = fiveKeys.keys.map((k) =>
            xdr.LedgerKey.fromXDR(k, 'base64')
          )
          const sd =
            opType === 'restoreFootprint'
              ? new SorobanDataBuilder()
                  .setReadWrite(xdrKeys)
                  .setResourceFee(BigInt(300_000))
              : new SorobanDataBuilder()
                  .setReadOnly(xdrKeys)
                  .setResourceFee(BigInt(1_400_000))
          return {
            transactionData: sd,
            latestLedger: 5_000,
          } as unknown as Awaited<
            ReturnType<BackupRentServer['simulateTransaction']>
          >
        },
        sendTransaction: async (tx) => {
          const opType = tx.operations[0]?.type ?? 'unknown'
          opsSent.push(opType)
          if (opType === 'restoreFootprint') restored = true
          return {
            status: 'PENDING',
            hash: Buffer.from(tx.hash()).toString('hex'),
          } as unknown as Awaited<
            ReturnType<BackupRentServer['sendTransaction']>
          >
        },
        getTransaction: async () =>
          ({
            status: 'SUCCESS',
            ledger: 5_010,
            resultXdr: { feeCharged: '1200000' },
          }) as unknown as Awaited<
            ReturnType<BackupRentServer['getTransaction']>
          >,
        getLedgerEntries: async (...keys) => ({
          latestLedger: 5_011,
          entries: keys.map((k, idx) => ({
            key: k,
            // Index 4 (K2's SignerData) had expired before restore!
            liveUntilLedgerSeq:
              !restored && idx === 4
                ? undefined
                : 5_010 + BACKUP_RENT_EXTEND_TO_LEDGERS,
          })),
        }),
      }
      return { server, opsSent }
    }

    // Detection alone (autoRestore: false)
    const detect = makeFakeServer(true)
    const skippedRes = await payBackupRent(
      { server: detect.server, passphrase: PASSPHRASE, sponsor, pollMs: 1 },
      { keys: fiveKeys.keys, autoRestore: false }
    )
    expect(skippedRes).toMatchObject({
      ok: false,
      stage: 'verify_skipped',
      code: 'RENT_ENTRY_EXPIRED',
      expiredKeys: [fiveKeys.keys[4]],
      feeStroops: '1200000',
    })

    // Full auto-restore: Extend -> detect expired -> RestoreFootprint -> Extend -> verify.
    const recover = makeFakeServer(true)
    const restoredRes = await payBackupRent(
      { server: recover.server, passphrase: PASSPHRASE, sponsor, pollMs: 1 },
      { keys: fiveKeys.keys, autoRestore: true }
    )
    expect(restoredRes).toMatchObject({
      ok: true,
      restored: true,
      feeStroops: '3600000',
      minLiveUntilLedger: 5_010 + BACKUP_RENT_EXTEND_TO_LEDGERS,
    })
    expect(recover.opsSent).toEqual([
      'extendFootprintTtl',
      'restoreFootprint',
      'extendFootprintTtl',
    ])

    // Clean path (all live): single ExtendFootprintTTL + post-tx verification read.
    const clean = makeFakeServer(false)
    const cleanRes = await payBackupRent(
      { server: clean.server, passphrase: PASSPHRASE, sponsor, pollMs: 1 },
      { keys: fiveKeys.keys }
    )
    expect(cleanRes).toMatchObject({
      ok: true,
      restored: false,
      feeStroops: '1200000',
      minLiveUntilLedger: 5_010 + BACKUP_RENT_EXTEND_TO_LEDGERS,
    })
    expect(clean.opsSent).toEqual(['extendFootprintTtl'])

    // TRY_AGAIN_LATER returns immediately with 0 fee and zero polling!
    let pollCalls = 0
    const retryLaterServer: BackupRentServer = {
      ...clean.server,
      sendTransaction: async (tx) =>
        ({
          status: 'TRY_AGAIN_LATER',
          hash: Buffer.from(tx.hash()).toString('hex'),
        }) as unknown as Awaited<
          ReturnType<BackupRentServer['sendTransaction']>
        >,
      getTransaction: async () => {
        pollCalls += 1
        throw new Error('must not poll on TRY_AGAIN_LATER')
      },
    }
    const retryRes = await payBackupRent(
      {
        server: retryLaterServer,
        passphrase: PASSPHRASE,
        sponsor,
        pollMs: 1,
        confirmTimeoutMs: 45_000,
      },
      { keys: fiveKeys.keys }
    )
    expect(retryRes).toMatchObject({
      ok: false,
      stage: 'send',
      code: 'RENT_TRY_AGAIN_LATER',
      feeStroops: '0',
    })
    expect(pollCalls).toBe(0)

    // Empty daily batch makes zero renewOne/RPC calls.
    let renewCalls = 0
    const emptyBatch = await runDailyBackupRentBatch({
      listDue: async () => [],
      renewOne: async () => {
        renewCalls++
        return { ok: true }
      },
    })
    expect(emptyBatch).toEqual({ checked: 0, renewed: 0, failed: 0 })
    expect(renewCalls).toBe(0)
  })

  it('action helpers estimate add/removal/rent fees and simulate signed calls against fee caps BEFORE calling claim', async () => {
    const sponsor = Keypair.random()
    const { SorobanDataBuilder } = await import('@stellar/stellar-sdk')
    const makeAccount = () =>
      ({
        accountId: () => sponsor.publicKey(),
        sequenceNumber: () => '200',
        incrementSequenceNumber: () => {},
      }) as unknown as Awaited<ReturnType<BackupActionServer['getAccount']>>

    const makeActionServer = (
      simFeeByFn: (fn: string) => bigint,
      sendStatus: 'PENDING' | 'TRY_AGAIN_LATER' = 'PENDING'
    ): BackupActionServer => ({
      getLatestLedger: async () => ({ sequence: 5_000 }),
      getAccount: async () => makeAccount(),
      getLedgerEntries: async () => ({ latestLedger: 5_000, entries: [] }),
      simulateTransaction: async (tx) => {
        const op = tx.operations[0] as unknown as {
          func?: {
            value?: { functionName?: unknown }
          }
        }
        const fnName = String(op?.func?.value?.functionName ?? 'call')
        return {
          transactionData: new SorobanDataBuilder().setResourceFee(
            simFeeByFn(fnName)
          ),
          latestLedger: 5_000,
        } as unknown as Awaited<
          ReturnType<BackupActionServer['simulateTransaction']>
        >
      },
      sendTransaction: async (tx) =>
        ({
          status: sendStatus,
          hash: Buffer.from(tx.hash()).toString('hex'),
        }) as unknown as Awaited<
          ReturnType<BackupActionServer['sendTransaction']>
        >,
      getTransaction: async () =>
        ({
          status: 'SUCCESS',
          ledger: 5_002,
          resultXdr: { feeCharged: '241196' },
        }) as unknown as Awaited<
          ReturnType<BackupActionServer['getTransaction']>
        >,
    })

    // Unsigned pre-passkey estimates apply ×2 add, ×3 removal, ×17 rent.
    const estServer = makeActionServer((fn) =>
      fn === 'add_context_rule' ? BigInt(200_000) : BigInt(100_000)
    )
    const addEst = await estimateBackupAddFees(
      { server: estServer, passphrase: PASSPHRASE, sponsor },
      { account: ACCOUNT, verifierContractId: VERIFIER }
    )
    expect(addEst).toMatchObject({
      ok: true,
      estimatedAddFeeStroops: (
        (BigInt(100) + BigInt(200_000)) *
        BigInt(2)
      ).toString(),
      estimatedRemovalFeeStroops: (
        (BigInt(100) + BigInt(100_000)) *
        BigInt(3)
      ).toString(),
      estimatedRentFeeStroops: (
        (BigInt(100) + BigInt(100_000)) *
        BigInt(17)
      ).toString(),
    })
    const remEst = await estimateBackupRemovalFee(
      { server: estServer, passphrase: PASSPHRASE, sponsor },
      { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 }
    )
    expect(remEst).toMatchObject({
      ok: true,
      estimatedFeeStroops: (
        (BigInt(100) + BigInt(100_000)) *
        BigInt(3)
      ).toString(),
    })

    // Signed removal over cap MUST fail at stage 'cap' BEFORE onBeforeSend/claim runs!
    const prepared = buildPreparedBackupEntry(
      { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
      { nonce: BigInt(999), signatureExpirationLedger: 5_060 }
    )
    const signed = buildSignedAuthEntryForTest({
      preparedEntryB64: prepared,
      ruleId: 1,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_2_HEX,
    })
    let claimCalled = 0
    const overCapRes = await submitSignedBackupCall(
      {
        server: makeActionServer(
          () => BACKUP_RECOVERY_MAX_FEE_STROOPS + BigInt(1)
        ),
        passphrase: PASSPHRASE,
        sponsor,
        pollMs: 1,
      },
      {
        spec: { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
        signedEntryB64: signed,
        maxTime: 1_900_000_000,
        onBeforeSend: async () => {
          claimCalled += 1
        },
      }
    )
    expect(overCapRes).toMatchObject({
      ok: false,
      stage: 'cap',
      code: 'BACKUP_FEE_OVER_CAP',
      feeStroops: '0',
    })
    expect(claimCalled).toBe(0)

    // Signed removal under cap calls onBeforeSend once, sends, and returns actual feeCharged.
    const okRes = await submitSignedBackupCall(
      {
        server: makeActionServer(() => BigInt(200_000)),
        passphrase: PASSPHRASE,
        sponsor,
        pollMs: 1,
      },
      {
        spec: { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
        signedEntryB64: signed,
        maxTime: 1_900_000_000,
        onBeforeSend: async () => {
          claimCalled += 1
        },
      }
    )
    expect(okRes).toMatchObject({
      ok: true,
      ledger: 5_002,
      feeStroops: '241196',
    })
    expect(claimCalled).toBe(1)

    // TRY_AGAIN_LATER on signed submit returns immediately with 0 fee.
    const retryRes = await submitSignedBackupCall(
      {
        server: makeActionServer(() => BigInt(200_000), 'TRY_AGAIN_LATER'),
        passphrase: PASSPHRASE,
        sponsor,
        pollMs: 1,
      },
      {
        spec: { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 0 },
        signedEntryB64: signed,
        maxTime: 1_900_000_000,
      }
    )
    expect(retryRes).toMatchObject({
      ok: false,
      stage: 'send',
      code: 'BACKUP_TRY_AGAIN_LATER',
      feeStroops: '0',
    })
  })
})
