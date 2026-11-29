/**
 * A passkey's payment account: an OpenZeppelin smart account whose only
 * signer is the passkey.
 *
 * The sponsor creates it: the address is the contract id of (the sponsor's
 * public key, a salt), with a salt of 32 random bytes chosen at
 * registration. The sponsor's key and the salt are stored on the credential
 * row. Only the sponsor can create a contract at the address: knowing the
 * salt (it is public once the creation is sent) is not enough, because the
 * creation must be authorized by the deployer. The account cannot be found
 * from the passkey alone, only with this backend's record, which `myPasskey`
 * returns to its owner as the birth record. An account counts only when the
 * sponsor's creation transaction installed exactly this passkey
 * (`checkBirth`).
 */
import { Address, StrKey, hash, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import { accountConstructorArgs } from '../sponsor/policy'

export type AccountCode = {
  /** Allowlisted account WASM hash, hex. */
  wasmHash: string
  /** The WebAuthn verifier contract the signer names. */
  verifier: string
  passphrase: string
  /** The sponsor's public key (G…): the deployer of new accounts. */
  deployer: string
}

function credentialBytes(credentialId: string): Buffer {
  return Buffer.from(isoBase64URL.toBuffer(credentialId))
}

/** 32 random bytes, hex: the salt of a new account's address. */
export function newAccountSalt(): string {
  return Buffer.from(randomBytes(32)).toString('hex')
}

function saltBytes(salt: string): Buffer {
  if (!/^[0-9a-f]{64}$/.test(salt)) throw new Error('The salt is not 32 bytes.')
  return Buffer.from(salt, 'hex')
}

function preimageFor(salt: string, deployer: string): xdr.ContractIdPreimage {
  if (!StrKey.isValidEd25519PublicKey(deployer)) {
    throw new Error('The deployer is not an account address.')
  }
  return xdr.ContractIdPreimage.contractIdPreimageFromAddress(
    new xdr.ContractIdPreimageFromAddress({
      address: Address.fromString(deployer).toScAddress(),
      salt: saltBytes(salt),
    } as never)
  )
}

/** The account address for a salt and a deployer on a network. */
export function accountAddress(
  salt: string,
  passphrase: string,
  deployer: string
): string {
  const id = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(passphrase)),
      contractIdPreimage: preimageFor(salt, deployer),
    } as never)
  )
  return StrKey.encodeContract(hash(Buffer.from(id.toXDR())))
}

/** The signer's key data, hex: the public key, then the credential id. */
export function signerKey(
  credentialId: string,
  publicKeyRawHex: string
): string {
  return Buffer.concat([
    Buffer.from(publicKeyRawHex, 'hex'),
    credentialBytes(credentialId),
  ]).toString('hex')
}

/**
 * The constructor arguments: one `External(verifier, publicKey ‖ credentialId)`
 * signer and no policies (the kit's `buildDeployTransaction`; the sponsor
 * compares a payload with the same function).
 */
export function constructorArgs(
  credentialId: string,
  publicKeyRawHex: string,
  verifier: string
): xdr.ScVal[] {
  return accountConstructorArgs(
    verifier,
    Buffer.from(signerKey(credentialId, publicKeyRawHex), 'hex')
  )
}

/** sha256 of the constructor argument vector, hex (the kit's
 * `birthConstructorArgsHash`, which lets it reconnect with no prompt). */
export function constructorArgsHash(
  credentialId: string,
  publicKeyRawHex: string,
  verifier: string
): string {
  const vec = xdr.ScVal.scvVec(
    constructorArgs(credentialId, publicKeyRawHex, verifier)
  )
  return Buffer.from(hash(Buffer.from(vec.toXDR()))).toString('hex')
}

/** What an account is built from: the verified passkey, its salt, and the
 * deployer stored with them. */
export type AccountSeed = {
  credentialId: string
  publicKeyRaw: string
  salt: string
  deployer: string
}

function createArgs(
  seed: AccountSeed,
  code: AccountCode
): xdr.CreateContractArgsV2 {
  return new xdr.CreateContractArgsV2({
    contractIdPreimage: preimageFor(seed.salt, seed.deployer),
    executable: xdr.ContractExecutable.contractExecutableWasm(
      Buffer.from(code.wasmHash, 'hex')
    ),
    constructorArgs: constructorArgs(
      seed.credentialId,
      seed.publicKeyRaw,
      code.verifier
    ),
  } as never)
}

/**
 * The deploy payload `{ func, auth }` (base64 XDR) and the signer key the
 * sponsor checks it against. The sponsor is the deployer and the
 * transaction's source, so its one auth entry is a source-account
 * authorization of exactly this creation: nothing to sign here. Built from
 * the verified credential, its stored salt and deployer only.
 */
export function deployPayload(
  seed: AccountSeed,
  code: AccountCode
): { func: string; auth: string[]; contractId: string; signerKey: string } {
  const args = createArgs(seed, code)
  const func = xdr.HostFunction.hostFunctionTypeCreateContractV2(args)
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function:
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
          args
        ),
      subInvocations: [],
    } as never),
  } as never)
  return {
    func: func.toXDR('base64'),
    auth: [auth.toXDR('base64')],
    contractId: accountAddress(seed.salt, code.passphrase, seed.deployer),
    signerKey: signerKey(seed.credentialId, seed.publicKeyRaw),
  }
}

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n)
  crypto.getRandomValues(b)
  return b
}

type Union<T> = { type: string; value: T }

/**
 * Checks a creation (a `CreateContractV2` host function, as found in the
 * transaction that created the account) installed exactly this passkey:
 * the allowlisted code, the stored deployer and salt, and these
 * constructor arguments. Returns a reason when it did not.
 */
export function checkBirth(
  func: xdr.HostFunction,
  seed: AccountSeed,
  code: AccountCode
): string | null {
  const hf = func as unknown as Union<xdr.CreateContractArgsV2>
  if (hf.type !== 'hostFunctionTypeCreateContractV2') return 'not_a_creation'
  const expected = createArgs(seed, code)
  const got = hf.value
  const b64 = (x: { toXDR(f: 'base64'): string }) => x.toXDR('base64')
  if (b64(got.contractIdPreimage) !== b64(expected.contractIdPreimage)) {
    return 'other_address'
  }
  if (b64(got.executable) !== b64(expected.executable)) return 'other_code'
  const gotArgs = xdr.ScVal.scvVec([...got.constructorArgs]).toXDR('base64')
  const wantArgs = xdr.ScVal.scvVec([...expected.constructorArgs]).toXDR(
    'base64'
  )
  return gotArgs === wantArgs ? null : 'other_signer'
}
