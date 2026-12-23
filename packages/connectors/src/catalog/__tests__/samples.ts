import { readFileSync } from 'node:fs';

/** Reads a shipped sample definition as a host would: from disk, not from a source import. */
export function sample(name: 'composio' | 'linear' | 'notion'): unknown {
  return JSON.parse(readFileSync(new URL(`../../../samples/connectors/${name}.json`, import.meta.url), 'utf8'));
}
