import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import type { ErrorReporterPorts } from '@jini-ai/core/errors/reporter';

/**
 * Supplies the browser clock, incident IDs and empty catalog for renderer failures.
 * The host supplies the sinks and versions because a renderer may need to log locally
 * even when its connection to the server or desktop process has failed.
 */
export function createBrowserIncidentReporterPorts(
  { logger, observability, versions }: Pick<ErrorReporterPorts, 'logger' | 'observability' | 'versions'>,
  _optional: Record<string, never> = {},
): ErrorReporterPorts {
  return {
    ids: { newId: () => mintToolErrorId({ randomHex }) },
    clock: { nowMs: () => Date.now() },
    catalog: createErrorCatalog({ sentences: [], scopes: [] }),
    logger,
    observability,
    versions,
  };
}

function randomHex({ bytes }: { bytes: number }): string {
  const random = globalThis.crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(random, byte => byte.toString(16).padStart(2, '0')).join('');
}
