/**
 * A passkey's payment account: an OpenZeppelin smart account whose only
 * signer is the passkey, deployed through `smart-account-kit`'s shared
 * deployer so the kit can find and reconnect to it later.
 *
 * The address is derived from the credential id alone (the kit's
 * `deriveContractAddress`): contract id of (deployer, salt = sha256(id)).
 * The deployer's key is public (seeded from a published string), so anyone
 * who knows a credential id could deploy at its address first with another
 * signer. The credential id stays between the browser and this backend
 * until our deploy lands, and an account counts only when its creation
 * transaction installed exactly this passkey (`checkBirth`).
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

function preimageFor(credentialId: string): xdr.ContractIdPreimage {
  return xdr.ContractIdPreimage.contractIdPreimageFromAddress(
    new xdr.ContractIdPreimageFromAddress({
      address: Address.fromString(kitDeployer().publicKey()).toScAddress(),
      salt: hash(credentialBytes(credentialId)),
    } as never)
  )
}

/** The account address for a credential id on a network. */
export function accountAddress(
  credentialId: string,
  passphrase: string
): string {
  const id = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(passphrase)),
      contractIdPreimage: preimageFor(credentialId),
    } as never)
  )
  return StrKey.encodeContract(hash(Buffer.from(id.toXDR())))
}

/**
 * The constructor arguments: one `External(verifier, publicKey ‖ credentialId)`
 * signer and no policies (the kit's `buildDeployTransaction`).
 */
export function constructorArgs(
  credentialId: string,
  publicKeyRawHex: string,
  verifier: string
): xdr.ScVal[] {
  const keyData = Buffer.concat([
    Buffer.from(publicKeyRawHex, 'hex'),
    credentialBytes(credentialId),
  ])
  const signer = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('External'),
    Address.fromString(verifier).toScVal(),
    xdr.ScVal.scvBytes(keyData),
  ])
  return [xdr.ScVal.scvVec([signer]), xdr.ScVal.scvMap([])]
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

function createArgs(
  credentialId: string,
  publicKeyRawHex: string,
  code: AccountCode
): xdr.CreateContractArgsV2 {
  return new xdr.CreateContractArgsV2({
    contractIdPreimage: preimageFor(credentialId),
    executable: xdr.ContractExecutable.contractExecutableWasm(
      Buffer.from(code.wasmHash, 'hex')
    ),
    constructorArgs: constructorArgs(
      credentialId,
      publicKeyRawHex,
      code.verifier
    ),
  } as never)
}

/**
 * The deploy payload `{ func, auth }` (base64 XDR), with the deployer's
 * entry signed until `validUntilLedger`. Built here from the verified
 * credential only: no client value reaches it.
 */
export async function deployPayload(
  credentialId: string,
  publicKeyRawHex: string,
  code: AccountCode,
  validUntilLedger: number
): Promise<{ func: string; auth: string[]; contractId: string }> {
  const args = createArgs(credentialId, publicKeyRawHex, code)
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
    contractId: accountAddress(credentialId, code.passphrase),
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
 * the allowlisted code, the kit's deployer and salt, and these constructor
 * arguments. Returns a reason when it did not.
 */
export function checkBirth(
  func: xdr.HostFunction,
  credentialId: string,
  publicKeyRawHex: string,
  code: AccountCode
): string | null {
  const hf = func as unknown as Union<xdr.CreateContractArgsV2>
  if (hf.type !== 'hostFunctionTypeCreateContractV2') return 'not_a_creation'
  const expected = createArgs(credentialId, publicKeyRawHex, code)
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
