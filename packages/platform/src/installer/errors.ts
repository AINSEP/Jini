export type ReleaseInstallErrorCode =
  | 'invalid_archive' | 'download_failed' | 'size_mismatch' | 'digest_mismatch' | 'disk_full';

export class ReleaseInstallError extends Error {
  constructor(readonly code: ReleaseInstallErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ReleaseInstallError';
  }
}
