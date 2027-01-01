import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
<<<<<<<< HEAD:packages/agent-harness/test/vitest/opencode-effort.test.ts
import { prepareOpenCodeConfig } from '../../src/adapters/opencode/config.js';

vi.mock('../../src/catalog.js', () => ({ fetchModelCatalog: async () => ({ anthropic: { models: {
========
import { prepareOpenCodeConfig } from '../src/adapters/opencode/config.js';

vi.mock('../src/catalog.js', () => ({ fetchModelCatalog: async () => ({ anthropic: { models: {
>>>>>>>> origin/codex/merge-a-1231:packages/agent-harness/tests/opencode-effort.test.ts
  budget: { reasoning_options: [{ type: 'budget_tokens' }] },
  adaptive: { reasoning_options: [{ type: 'effort', values: ['high'] }] },
  plain: {},
} } }) }));

it.each(['budget', 'plain', 'adaptive', 'unknown'])('checks native Anthropic effort support for %s', async model => {
  const home = await mkdtemp(join(tmpdir(), 'config-test-'));
  try {
    const config = await prepareOpenCodeConfig({ provider: 'anthropic', model, apiKey: 'fixture-key',
      loadUserConfig: false, reasoningEffort: 'high' }, { npm: '', baseUrl: '', placeholder: '', reviewUrl: '' }, home, home, {});
    const json = JSON.stringify(config);
    const supported = model === 'adaptive' || model === 'unknown';
    expect(json.includes('"thinking":{"type":"adaptive"}')).toBe(supported);
    expect(json.includes('"effort":"high"')).toBe(supported);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
