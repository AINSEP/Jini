import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractSymbols } from '../lib/api-surface.js';

const contract: { requiredRuntime: string[]; requiredTypes: string[]; forbiddenSymbols: string[] } =
  JSON.parse(readFileSync(new URL('../testing/provider-public-surface.json', import.meta.url), 'utf8'));
const pkgDir = fileURLToPath(new URL('../../packages/agent-runtime', import.meta.url));
const files = ['src/index.ts', 'src/providers/index.ts'];
const surfaces = extractSymbols({ pkgDir, files });

describe.each(files)('provider public contract through %s', file => {
  it('keeps reduction state and request helpers off the public surface', () => {
    const symbols = surfaces[file]!;
    expect(contract.forbiddenSymbols.filter(name => Object.hasOwn(symbols, name))).toEqual([]);
  });

  it('preserves every consumer provider function and DTO type', () => {
    const symbols = surfaces[file]!;
    const required = [...contract.requiredRuntime, ...contract.requiredTypes];
    expect(required.filter(name => !Object.hasOwn(symbols, name))).toEqual([]);
  });
});
