/**
 * Random bytes and a settings hash without `node:crypto`, for code that runs
 * in Convex's default runtime (the gift, the sponsor and the account deploy).
 */
import { hash } from '@stellar/stellar-sdk'
import { bytesToHex } from './chain/ids'

/** SHA-256 of `text`'s UTF-8 bytes, lower-case hex. */
export function sha256Hex(text: string): string {
  return bytesToHex(hash(new TextEncoder().encode(text)))
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n))
}
