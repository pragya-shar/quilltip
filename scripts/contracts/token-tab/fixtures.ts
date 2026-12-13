/** Ledger entries as an RPC server returns them, for the tests of the tool. */
import { Address, xdr } from '@stellar/stellar-sdk'

/** The contract instance entry a Tab deployment leaves, running `hash`. */
export const instanceEntryXdr = (hash: string, contractId: string): string =>
  xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.fromXDR(Buffer.alloc(4)),
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: (
        xdr.ContractDataDurability as unknown as {
          persistent: xdr.ContractDataDurability
        }
      ).persistent,
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(
            Buffer.from(hash, 'hex')
          ),
          storage: null,
        } as never)
      ),
    } as never)
  ).toXDR('base64')

/** The code entry of the Wasm with this hash. The code itself is not read. */
export const codeEntryXdr = (hash: string): string =>
  xdr.LedgerEntryData.contractCode(
    new xdr.ContractCodeEntry({
      ext: xdr.ExtensionPoint.fromXDR(Buffer.alloc(4)),
      hash: Buffer.from(hash, 'hex'),
      code: Buffer.alloc(1),
    } as never)
  ).toXDR('base64')

/** A fee of 100 stroops, this result code with no operations, no extension. */
export function resultXdrOf(code: number): string {
  // Only success (0) and failed (-1) are followed by a list of operations.
  const bytes = Buffer.alloc(code === 0 || code === -1 ? 20 : 16)
  bytes.writeUInt32BE(100, 4)
  bytes.writeInt32BE(code, 8)
  return bytes.toString('base64')
}
export const RESULT_XDR = resultXdrOf(0)
