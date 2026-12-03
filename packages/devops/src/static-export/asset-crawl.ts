import type { FailedAsset } from './contracts.js';

const MAX_ASSETS = 2000;
const MAX_DEPENDENCY_DEPTH = 8;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_TOTAL_JSON_BYTES = 8 * MAX_JSON_BYTES;
const TOTAL_JSON_LIMIT_REASON = `JSON asset discovery exceeds the ${MAX_TOTAL_JSON_BYTES} byte total limit.`;
export interface AssetQueueItem { url: string; depth: number; crawlCss: boolean }
export interface AssetCrawl {
  queue: AssetQueueItem[];
  queued: Set<string>;
  failed: FailedAsset[];
  countRefused: boolean;
  depthRefused: boolean;
  jsonBytes: number;
}

export function createAssetCrawl(_required: Record<string, never>, _optional = {}): AssetCrawl {
  return { queue: [], queued: new Set(), failed: [], countRefused: false, depthRefused: false, jsonBytes: 0 };
}

function reachedAssetLimit({ state, url, depth }: { state: AssetCrawl; url: string; depth: number }): boolean {
  if (depth > MAX_DEPENDENCY_DEPTH) {
    if (!state.depthRefused) state.failed.push({ url, reason: `Asset discovery stopped after ${MAX_DEPENDENCY_DEPTH} dependency levels.` });
    state.depthRefused = true;
    return true;
  }
  if (state.queue.length >= MAX_ASSETS) {
    if (!state.countRefused) state.failed.push({ url, reason: `Asset discovery stopped after ${MAX_ASSETS} assets.` });
    state.countRefused = true;
    return true;
  }
  return false;
}

/** Bound queue memory as well as requests. Report a limit once instead of silently making an
 * incomplete artifact look successful, or retaining an unbounded list of refused references. */
export function enqueueAssets({ state, urls, depth, crawlCss }: { state: AssetCrawl; urls: readonly string[]; depth: number; crawlCss: boolean }, _optional = {}): void {
  for (const url of urls) {
    if (state.queued.has(url)) continue;
    if (reachedAssetLimit({ state, url, depth })) return;
    state.queued.add(url);
    state.queue.push({ url, depth, crawlCss });
  }
}

/** Charge actual streamed bytes, including failed attempts; Content-Length is untrusted. */
function chargeJsonBytes({ state, bytes, chunkBytes }: { state: AssetCrawl; bytes: number; chunkBytes: number }, _optional = {}): void {
  state.jsonBytes += chunkBytes;
  if (bytes > MAX_JSON_BYTES) throw new Error(`JSON asset exceeds the ${MAX_JSON_BYTES} byte limit.`);
  if (state.jsonBytes > MAX_TOTAL_JSON_BYTES) throw new Error(TOTAL_JSON_LIMIT_REASON);
}

/** Bound JSON before allocating/parsing it. Other asset types retain their existing byte policy,
 * so introducing recursive manifests does not impose a new size limit on public videos. */
export async function readAssetData({ response, state }: { response: Response; state: AssetCrawl }, _optional = {}): Promise<Buffer> {
  if (!/\bjson\b/i.test(response.headers.get('content-type') ?? '')) return Buffer.from(await response.arrayBuffer());
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    if (state.jsonBytes >= MAX_TOTAL_JSON_BYTES) throw new Error(TOTAL_JSON_LIMIT_REASON);
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      chargeJsonBytes({ state, bytes, chunkBytes: chunk.value.byteLength });
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, bytes);
  } catch (error) {
    // A cancellation failure must not replace the useful bounded-read refusal.
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}
