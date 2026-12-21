export type OfficeErrorCode =
  | 'not-found'
  | 'already-exists'
  | 'stale-revision'
  | 'stale-delete-revision'
  | 'trashed'
  | 'cancelled'
  | 'bad-format'
  | 'invalid-range'
  | 'missing-capability'
  | 'io-failed'
  | 'invalid-page'
  | 'invalid-data'
  | 'transaction-closed'
  | 'transaction-failed';

export class OfficeError extends Error {
  override readonly name = 'OfficeError';

  constructor(readonly code: OfficeErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}
