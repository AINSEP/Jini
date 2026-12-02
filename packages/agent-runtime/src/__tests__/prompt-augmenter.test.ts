import { describe, expect, it } from 'vitest';
import type { PromptAugmenter } from '@jini-ai/core/contracts/agents';
import { noopPromptAugmenter } from '../prompt-augmenter.js';

describe('port satisfaction: PromptAugmenter', () => {
  it('the no-op default passes the base prompt through unchanged', () => {
    const result = noopPromptAugmenter.augmentUserRequest({
      basePrompt: 'hello',
      selection: { items: [] },
      agentId: 'claude',
      hasPriorAssistantTurn: false,
    });
    expect(result).toBe('hello');
    expect(noopPromptAugmenter.contextKinds()).toContain('file');
  });

  it('a custom augmenter satisfies the interface and can inject context + a system overlay', async () => {
    const stub: PromptAugmenter = {
      contextKinds: () => ['design-system'],
      augmentUserRequest: async ({ basePrompt, selection }) =>
        `${basePrompt}\n\n[context: ${selection.items.map((i) => i.label).join(', ')}]`,
      systemOverlay: ({ agentId }) => `overlay-for-${agentId}`,
    };
    const augmented = await stub.augmentUserRequest({
      basePrompt: 'build a button',
      selection: { items: [{ id: 'ds-1', kind: 'design-system', label: 'Brand Kit' }] },
      agentId: 'claude',
      hasPriorAssistantTurn: true,
    });
    expect(augmented).toBe('build a button\n\n[context: Brand Kit]');
    expect(stub.systemOverlay!({ agentId: 'codex', turnIndex: 0 })).toBe('overlay-for-codex');
  });
});
