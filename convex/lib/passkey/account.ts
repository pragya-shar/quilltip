/**
 * A passkey's payment account: an OpenZeppelin smart account whose only
 * signer is the passkey, deployed through `smart-account-kit`'s shared
 * deployer so the kit can find and reconnect to it later.
 *
 * The address is the contract id of (deployer, salt), with a salt of 32
 * random bytes chosen at registration and stored on the credential row
 * (`newAccountSalt`). The deployer's key is public (seeded from a published
 * string), so a salt that could be computed (the kit's default is the
 * credential id's sha256) would let anyone who learns the credential id
 * deploy at the address first with another signer. A random salt makes the
 * address unknowable until this backend deploys it. The cost: the account
 * cannot be found from the passkey alone, only with this backend's record,
 * which `myPasskey` returns to its owner as the kit's birth record. An
 * account still counts only when its creation transaction installed exactly
 * this passkey (`checkBirth`).
 */
import {
  Address,
  Keypair,
  StrKey,
  authorizeEntry,
  hash,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import { accountConstructorArgs } from '../sponsor/policy'

/** `smart-account-kit` 0.10.0 `DEFAULT_DEPLOYER_SEED`: public by design. */
export const KIT_DEPLOYER_SEED = 'openzeppelin-smart-account-kit'

export function kitDeployer(): Keypair {
  return Keypair.fromRawEd25519Seed(
    hash(Buffer.from(KIT_DEPLOYER_SEED)) as unknown as Buffer
  )
}

export type AccountCode = {
  /** Allowlisted account WASM hash, hex. */
  wasmHash: string
  /** The WebAuthn verifier contract the signer names. */
  verifier: string
  passphrase: string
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

function preimageFor(salt: string): xdr.ContractIdPreimage {
  return xdr.ContractIdPreimage.contractIdPreimageFromAddress(
    new xdr.ContractIdPreimageFromAddress({
      address: Address.fromString(kitDeployer().publicKey()).toScAddress(),
      salt: saltBytes(salt),
    } as never)
  )
}

/** The account address for a salt on a network. */
export function accountAddress(salt: string, passphrase: string): string {
  const id = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(passphrase)),
      contractIdPreimage: preimageFor(salt),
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

/** What an account is built from: the verified passkey and its salt. */
export type AccountSeed = {
  credentialId: string
  publicKeyRaw: string
  salt: string
}

function createArgs(
  seed: AccountSeed,
  code: AccountCode
): xdr.CreateContractArgsV2 {
  return new xdr.CreateContractArgsV2({
    contractIdPreimage: preimageFor(seed.salt),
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
 * The deploy payload `{ func, auth }` (base64 XDR), with the deployer's
 * entry signed until `validUntilLedger`, and the signer key the sponsor
 * checks it against. Built here from the verified credential and its stored
 * salt only: no client value reaches it.
 */
export async function deployPayload(
  seed: AccountSeed,
  code: AccountCode,
  validUntilLedger: number
): Promise<{
  func: string
  auth: string[]
  contractId: string
  signerKey: string
}> {
  const args = createArgs(seed, code)
  const func = xdr.HostFunction.hostFunctionTypeCreateContractV2(args)
  const deployer = kitDeployer()
  const nonce = BigInt.asIntN(
    64,
    BigInt('0x' + Buffer.from(randomBytes(8)).toString('hex'))
  )
  const unsigned = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(deployer.publicKey()).toScAddress(),
        nonce,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      } as never)
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function:
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
          args
        ),
      subInvocations: [],
    } as never),
  } as never)
  const signed = await authorizeEntry(
    unsigned,
    deployer,
    validUntilLedger,
    code.passphrase
  )
  return {
    func: func.toXDR('base64'),
    auth: [signed.toXDR('base64')],
    contractId: accountAddress(seed.salt, code.passphrase),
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
 * the allowlisted code, the kit's deployer and the stored salt, and these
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
