import type { ErrorCode } from '../../shared/protocol.ts'

/** A refusal the client is told about. Everything else that is thrown becomes `internal`. */
export class ApiError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode) {
    super(code)
    this.code = code
  }
}
