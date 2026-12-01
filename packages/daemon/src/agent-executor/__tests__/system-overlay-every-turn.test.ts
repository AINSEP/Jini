import { describe, expect, it } from 'vitest';
import { getAgentDef } from '@jini-ai/agent-runtime';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { resolveSystemPromptOverlayDelivery } from '../launch.js';

const overlay = 'Always follow the house rules.';
const prompt = 'Help with my project.';
const prefix = `<system-instructions>\n${overlay}\n</system-instructions>\n\n`;
const base = {
  systemPromptDelivery: undefined,
  resumesSessionViaCli: undefined,
  resumesSessionViaAcpLoad: undefined,
  overlay, prompt, resumeSessionId: undefined,
};

function definition(id: string): RuntimeAgentDef {
  const def = getAgentDef({ id });
  if (!def) throw new Error(`Missing runtime definition: ${id}`);
  return def;
}

describe('system overlays on every turn', () => {
  it.each(['codebuddy', 'amr'])('%s receives fresh delimited instructions on cold and resumed turns', id => {
    const def = definition(id);
    for (const resumeSessionId of [undefined, 'prior-session']) {
      const input = { ...base, ...def, prompt, overlay, resumeSessionId };
      const delivery = resolveSystemPromptOverlayDelivery(input, { capabilities: undefined });
      expect(delivery).toEqual({ promptPrefix: prefix, prompt: prefix + prompt, extraArgs: [], envOverrides: {} });
      expect(input.prompt).toBe(prompt);
    }
  });

  it.each(['claude', 'pi'])('%s prefers its native system flag on cold and resumed turns', id => {
    const def = definition(id);
    for (const resumeSessionId of [undefined, 'prior-session']) {
      const delivery = resolveSystemPromptOverlayDelivery({ ...base, ...def, resumeSessionId }, { capabilities: { appendSystemPrompt: true } });
      expect(delivery).toEqual({ promptPrefix: '', prompt, extraArgs: ['--append-system-prompt', overlay], envOverrides: {} });
    }
  });

  it.each([undefined, 'prior-session'])('a failed Claude probe preserves instructions and requests one warning (session %s)', resumeSessionId => {
    const def = definition('claude');
    const delivery = resolveSystemPromptOverlayDelivery({ ...base, ...def, resumeSessionId }, { capabilities: { appendSystemPrompt: false } });
    expect(delivery).toEqual({
      promptPrefix: prefix, prompt: prefix + prompt, extraArgs: [], envOverrides: {},
      warning: 'The agent cannot accept its system prompt flag; sending system instructions before the user message instead.',
    });
  });

  it.each([undefined, 'prior-session'])('Codex uses native developer instructions (session %s)', resumeSessionId => {
    const def = definition('codex');
    const instructions = 'Keep "quoted" rules.\nUse C:\\work.\tThen continue.';
    const delivery = resolveSystemPromptOverlayDelivery({ ...base, ...def, overlay: instructions, resumeSessionId }, { capabilities: undefined });
    expect(def.systemPromptDelivery).toEqual({ strategy: 'config-override', flag: '-c', key: 'developer_instructions' });
    const encoded = String.raw`developer_instructions="Keep \"quoted\" rules.\nUse C:\\work.\tThen continue."`;
    expect(delivery).toEqual({ promptPrefix: '', prompt, extraArgs: ['-c', encoded], envOverrides: {} });
  });

  it('does not rely on the transcript retaining earlier system instructions', () => {
    // A runtime may compact away prior prompt text; the current turn still carries fresh rules.
    const summary = 'Conversation summary: the user is working on a project.';
    const delivery = resolveSystemPromptOverlayDelivery({
      ...base, prompt: summary, resumesSessionViaCli: true, resumeSessionId: 'prior-session',
    }, { capabilities: undefined });
    expect(delivery).toEqual({ promptPrefix: prefix, prompt: prefix + summary, extraArgs: [], envOverrides: {} });
  });

  it('fallback takes the current overlay on each turn without mutating the user prompt', () => {
    const input = { ...base, resumesSessionViaCli: true, resumeSessionId: 'same-session' };
    const first = resolveSystemPromptOverlayDelivery(input, { capabilities: undefined });
    const second = resolveSystemPromptOverlayDelivery({ ...input, overlay: 'Updated rules.' }, { capabilities: undefined });
    expect(first.prompt).toBe(prefix + prompt);
    expect(second.prompt).toBe(`<system-instructions>\nUpdated rules.\n</system-instructions>\n\n${prompt}`);
    expect(second.prompt).not.toContain(overlay);
    expect(input.prompt).toBe(prompt);
  });
});
