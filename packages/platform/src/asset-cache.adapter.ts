import { createRequire } from 'node:module';
import type { LookupFunction } from 'node:net';
import type { Agent, Dispatcher } from 'undici';

const require = createRequire(import.meta.url);

/** The undici types the asset cache exposes, owned here so only this adapter depends on the vendor package. */
export type AssetCacheAgent = Agent;
export type AssetCacheDispatcher = Dispatcher;

/** Construct the dispatcher with platform's required undici dependency; the cache owns lookup validation.
 * @throws When the Agent cannot be constructed.
 */
export function createUndiciAssetCacheDispatcher({ lookup }: { lookup: LookupFunction }, _options: Record<string, never> = {}): Agent {
  const { Agent } = require('undici') as typeof import('undici');
  return new Agent({ connect: { lookup } });
}
