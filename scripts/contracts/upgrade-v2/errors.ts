/**
 * The two ways a step ends without its result. A `Refusal` is a decision of
 * the tool: a value is wrong or a rule is not met. A `ReadFailed` is an answer
 * the tool did not get. It is never taken for an absent entry or for a wrong
 * value.
 */

export type RefusalCode =
  | 'BAD_FILE'
  | 'NETWORK_MISMATCH'
  | 'WRONG_WASM'
  | 'NO_WASM'
  | 'LOG'
  | 'LOG_ANCHOR'
  | 'ENVELOPE_OPEN'
  | 'UNKNOWN_SEND'
  | 'SEQUENCE'
  | 'UNPROVEN'
  | 'TOO_LATE'
  | 'CONTRACT_MISSING'
  | 'UNKNOWN_CODE'
  | 'STATE_DIFFERS'
  | 'CODE_MISSING'
  | 'CODE_ARCHIVED'
  | 'CODE_SHORT'
  | 'CODE_NOT_NEW'
  | 'MINTER_CONFLICT'
  | 'OTHER_ATTESTER'
  | 'ROLE_ADMIN_SET'
  | 'ROLE_MISSING'
  | 'ROLE_ARCHIVED'
  | 'QUIET'
  | 'SIMULATION'
  | 'RESTORE'
  | 'CALL'
  | 'AUTHORIZATION'
  | 'FOOTPRINT'
  | 'FUNDS'
  | 'CEILING'
  | 'CONFIRM'
  | 'SIGNER'
  | 'TX_FAILED'
  | 'TX_ABSENT'
  | 'PROOF'
  | 'REQUEST_LIMIT'

export class Refusal extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string
  ) {
    super(`${code}: ${message}`)
    this.name = 'Refusal'
  }
}

export class ReadFailed extends Error {
  constructor(message: string) {
    super(`read failed: ${message}`)
    this.name = 'ReadFailed'
  }
}
