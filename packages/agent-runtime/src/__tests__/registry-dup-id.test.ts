import { describe, expect, it, vi } from 'vitest';

// Mock the two definition owners before evaluating the real registry's duplicate-ID guard.
vi.mock('../defs/aider/index.js', () => ({ aiderAgentDef: { id: 'dup-id', name: 'A' } }));
vi.mock('../defs/amp/index.js', () => ({ ampAgentDef: { id: 'dup-id', name: 'B' } }));

describe('registry duplicate-id guard', () => {
  it('throws at module-eval time when two defs share the same id', async () => {
    await expect(import('../registry.js')).rejects.toThrow('Duplicate agent definition id: dup-id');
  });
});
