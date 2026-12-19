import { MediaProviderError } from '../provider-error.js';

export function deepInfraSeed(seed: number | undefined): number | undefined {
  // Keep zero and omit an unspecified seed so the provider can choose its own.
  if (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > 2147483647)) {
    throw new MediaProviderError('invalid_request', 'DeepInfra seed must be an integer from 0 to 2147483647.');
  }
  return seed;
}

export function requireDeepInfraCredential({ credentials }: { credentials: { apiKey?: string } }): void {
  if (!credentials.apiKey) {
    throw new MediaProviderError('missing_credential', 'DeepInfra requires an API key. Configure the credential or set DEEPINFRA_API_KEY.');
  }
}
