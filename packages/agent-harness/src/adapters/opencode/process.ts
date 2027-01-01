import { loadOpenCodePackage } from './packages.js';
import { startOpenCodeWithClient, type OpenCodeProcessOptions } from './process-host.js';

export { bundledOpenCode, type OpenCodeProcessOptions } from './process-host.js';

export function loadClient() {
  return loadOpenCodePackage('@opencode-ai/sdk', () => import('@opencode-ai/sdk/v2'));
}

export async function startOpenCode(options: OpenCodeProcessOptions) {
  return startOpenCodeWithClient(options, loadClient);
}
