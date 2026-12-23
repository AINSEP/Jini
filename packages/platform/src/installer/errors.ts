export type ReleaseInstallErrorCode =
  | 'invalid_archive' | 'download_failed' | 'size_mismatch' | 'digest_mismatch' | 'disk_full';

export class ReleaseInstallError extends Error {
  /** For `disk_full`: the free space the install asks for. */
  readonly bytesNeeded?: number;

  constructor(readonly code: ReleaseInstallErrorCode, message: string, options?: ErrorOptions & { bytesNeeded?: number }) {
    super(message, options);
    this.name = 'ReleaseInstallError';
    if (options?.bytesNeeded !== undefined) this.bytesNeeded = options.bytesNeeded;
  }
}

export function unsafeArchive(detail: string): ReleaseInstallError {
  return new ReleaseInstallError('invalid_archive', 'The release archive is not safe to unpack: ' + detail + '.');
}

export function damagedArchive(): ReleaseInstallError {
  return unsafeArchive('it is damaged or malformed');
}
