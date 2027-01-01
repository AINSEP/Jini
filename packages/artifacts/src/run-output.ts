import type { ArtifactRecord } from './store.js';

type Owner = { readonly appId: string; readonly runId: string };
type Read = Owner & { readonly claim: string; readonly maxBytes?: number };

/** One instance per run. The generator holds issue and complete. The host supplies
 * authenticated app and run IDs on reads and retains the instance for the output lifetime.
 * A claim resolves only to its own immutable snapshot, even if the named artifact changes. */
export function createRunArtifactAccess({ appId, runId }: Owner, _options = {}) {
  if (!appId.trim() || !runId.trim()) throw new TypeError('An app and run are required.');
  const outputs = new Map<string, { filename: string; bytes: Uint8Array }>();
  let completed = false;
  return {
    issue({ name, content }: Pick<ArtifactRecord, 'name' | 'content'>): string {
      if (completed) throw new Error('Cannot issue an output for a completed run.');
      const claim = globalThis.crypto.randomUUID();
      outputs.set(claim, { filename: name, bytes: new Uint8Array(content) });
      return claim;
    },
    complete() { completed = true; },
    read(input: Read) {
      if (!completed || input.appId !== appId || input.runId !== runId) return null;
      const output = outputs.get(input.claim);
      if (!output) return null;
      const { filename, bytes } = output;
      if (input.maxBytes !== undefined && (Number.isNaN(input.maxBytes) || bytes.byteLength > input.maxBytes)) return null;
      return { runId, claim: input.claim, filename, bytes: bytes.slice() };
    },
  };
}
