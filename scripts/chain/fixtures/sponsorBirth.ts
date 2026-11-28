/**
 * A passkey account's creation as the server builds it, for tests: the
 * sponsor is the deployer and authorizes its own creation as the source. The
 * account code, verifier and signer key are the kit fixture's (public data).
 */
import { Address, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { contractIdFor } from '../../../convex/lib/sponsor/policy'
import deploy from './sponsor-deploy.json'

const TESTNET = 'Test SDF Network ; September 2015'

export function sponsorBirth(
  sponsorPublicKey: string,
  salt: Buffer = Buffer.alloc(32, 7),
  passphrase = TESTNET
): { func: string; auth: string[]; contractId: string; signerKey: string } {
  const kit = (
    xdr.HostFunction.fromXDR(deploy.func, 'base64') as unknown as {
      value: xdr.CreateContractArgsV2
    }
  ).value
  const preimage = xdr.ContractIdPreimage.contractIdPreimageFromAddress(
    new xdr.ContractIdPreimageFromAddress({
      address: new Address(sponsorPublicKey).toScAddress(),
      salt,
    } as never)
  )
  const create = new xdr.CreateContractArgsV2({
    contractIdPreimage: preimage,
    executable: kit.executable,
    constructorArgs: [...kit.constructorArgs],
  } as never)
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function:
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
          create
        ),
      subInvocations: [],
    } as never),
  } as never)
  return {
    func: xdr.HostFunction.hostFunctionTypeCreateContractV2(create).toXDR(
      'base64'
    ),
    auth: [auth.toXDR('base64')],
    contractId: contractIdFor(preimage, passphrase),
    signerKey: deploy.signerKey,
  }
}
