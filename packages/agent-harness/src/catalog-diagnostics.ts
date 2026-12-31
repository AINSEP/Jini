import { channel } from 'node:diagnostics_channel';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';

/** Optional metadata and background refresh failures must not interrupt a usable model list. */
export function reportCatalogFailure(operation: string, error: unknown): void {
  channel('jini.agent-harness.catalog').publish({ operation, reason: describeErrorForLog({ err: error }) });
}
