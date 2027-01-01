import { withFileLock, writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import type { ComputerProviderKeyOptions } from '../computer-provider-keys.js';

export const storage: ComputerProviderKeyOptions['storage'] = {
  withFileLock, writeJsonFileAtomicAsync, sealer: keyring => new AesGcmSecretSealer({ keyring }),
};
