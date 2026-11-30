import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPackageSurface } from './api-surface.js';
import { readPackageJson } from './pack-jini-packages.js';

interface ProviderSurfaceContract {
  requiredRuntime: string[];
  requiredTypes: string[];
  forbiddenSymbols: string[];
}

// Keep the same contract in installed declarations and the plain Node consumer: either
// half can otherwise look clean while stale build output leaks values or drops DTOs.
const contract: ProviderSurfaceContract = JSON.parse(readFileSync(
  new URL('../testing/provider-public-surface.json', import.meta.url), 'utf8',
));

export function assertPackedProviderSurface({ hostDir }: { hostDir: string }): void {
  const pkgDir = join(hostDir, 'node_modules', '@jini-ai', 'agent-runtime');
  const manifest = readPackageJson({ dir: pkgDir });
  const symbols = buildPackageSurface({ pkgDir, exportsField: manifest.exports })['.']?.symbols ?? {};
  for (const name of contract.forbiddenSymbols) {
    if (Object.hasOwn(symbols, name)) {
      throw new Error(`packed-consumer: @jini-ai/agent-runtime exposes internal ${name}`);
    }
  }
  for (const name of [...contract.requiredRuntime, ...contract.requiredTypes]) {
    if (!Object.hasOwn(symbols, name)) {
      throw new Error(`packed-consumer: @jini-ai/agent-runtime is missing public ${name}`);
    }
  }
}
