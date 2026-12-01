import { describe, expect, it } from 'vitest';
import {
  sanitizeCustomModel,
  validateRuntimeSelection,
} from '../models.js';
import { modelReasoningOptions } from '../core/model-discovery-shared.js';

describe('validateRuntimeSelection', () => {
  const agents = [{ id: 'runtime', available: true, authStatus: 'ok' as const, modelsSource: 'live' as const, models: [
    { id: 'new-from-catalog', label: 'New', reasoning: [{ id: 'high', label: 'High' }] },
    { id: 'small', label: 'Small', reasoning: [] },
  ], reasoningOptions: [{ id: 'ultra', label: 'Ultra' }] }];
  it('accepts newly discovered ids and default sentinels without an allowlist', () => {
    expect(validateRuntimeSelection({ agents, agentId: 'runtime', modelId: 'new-from-catalog', effort: 'high' })).toBeNull();
    expect(validateRuntimeSelection({ agents, agentId: 'runtime', modelId: '', effort: '' })).toBeNull();
  });
  it('refuses unknown models with the actual available list', () => {
    expect(validateRuntimeSelection({ agents, agentId: 'runtime', modelId: 'missing' })).toContain('Available models: new-from-catalog, small');
  });
  it('honors each model\'s effort vocabulary, including an explicitly empty one', () => {
    expect(validateRuntimeSelection({ agents, agentId: 'runtime', modelId: 'new-from-catalog', effort: 'ultra' })).toContain('Available effort levels: high');
    expect(validateRuntimeSelection({ agents, agentId: 'runtime', modelId: 'small', effort: 'high' })).toContain('Unknown effort');
  });
  it('refuses unavailable agents and lists available agents', () => {
    expect(validateRuntimeSelection({ agents: [...agents, { id: 'offline', available: false, modelsSource: 'fallback', models: [] }], agentId: 'offline' })).toContain('Available agents: runtime');
  });
  it.each(['missing', 'unknown', undefined] as const)('refuses unready credentials (%s)', authStatus => {
    const { authStatus: _ready, ...unprobed } = agents[0]!;
    const agent = authStatus ? { ...unprobed, authStatus } : unprobed;
    expect(validateRuntimeSelection({ agents: [agent], agentId: 'runtime', modelId: 'small' })).toContain('Credentials');
  });
  it('uses resolved concrete IDs, refusing aliases and routing modes', () => {
    const catalog = [{ ...agents[0]!, models: [
      { id: 'opus', label: 'Opus', identityKind: 'alias' as const, resolvedId: 'claude-future', reasoning: [{ id: 'high', label: 'High' }] },
      { id: 'auto', label: 'Automatic', identityKind: 'routing-mode' as const },
      { id: 'latest', label: 'Latest' },
    ] }];
    expect(validateRuntimeSelection({ agents: catalog, agentId: 'runtime', modelId: 'claude-future', effort: 'high' })).toBeNull();
    for (const modelId of ['opus', 'auto', 'latest']) expect(validateRuntimeSelection({ agents: catalog, agentId: 'runtime', modelId })).toContain('Available models: claude-future');
    expect(validateRuntimeSelection({ agents: [{ ...catalog[0]!, supportsConcreteModelSelection: false }], agentId: 'runtime', modelId: 'claude-future' })).toContain('cannot pin');
  });
  it('resolves Default before validating model-specific effort', () => {
    const catalog = [{ ...agents[0]!, defaultModelResolution: { status: 'resolved' as const, id: 'small', source: 'cli' as const, resolvedAt: 'now', launchFingerprint: 'test' } }];
    for (const modelId of ['', 'default']) {
      expect(validateRuntimeSelection({ agents: catalog, agentId: 'runtime', modelId, effort: 'ultra' })).toContain('Unknown effort');
    }
    expect(validateRuntimeSelection({ agents, agentId: 'runtime', effort: 'ultra' })).toContain('Default model');
  });
  it('refuses static fallback catalogs even when they contain the requested id', () => {
    expect(validateRuntimeSelection({ agents: [{ ...agents[0]!, modelsSource: 'fallback' }], agentId: 'runtime', modelId: 'small' })).toContain('Live model catalog');
  });
});

describe('sanitizeCustomModel', () => {
  it('rejects non-string input', () => {
    expect(sanitizeCustomModel({ id: null })).toBeNull();
    expect(sanitizeCustomModel({ id: undefined })).toBeNull();
    expect(sanitizeCustomModel({ id: 42 as unknown as string })).toBeNull();
  });

  it('rejects an empty or all-whitespace string', () => {
    expect(sanitizeCustomModel({ id: '' })).toBeNull();
    expect(sanitizeCustomModel({ id: '   ' })).toBeNull();
  });

  it('rejects a string over 200 chars', () => {
    expect(sanitizeCustomModel({ id: 'a'.repeat(201) })).toBeNull();
  });

  it('rejects a string that does not start with an alphanumeric', () => {
    expect(sanitizeCustomModel({ id: '-leading-dash' })).toBeNull();
    expect(sanitizeCustomModel({ id: '.leading-dot' })).toBeNull();
  });

  it('rejects a string containing disallowed characters', () => {
    expect(sanitizeCustomModel({ id: 'model with spaces' })).toBeNull();
    expect(sanitizeCustomModel({ id: 'model;rm -rf' })).toBeNull();
  });

  it('accepts a well-formed model id and trims surrounding whitespace', () => {
    expect(sanitizeCustomModel({ id: '  gpt-5/mini_v2.1:latest@east  ' })).toBe('gpt-5/mini_v2.1:latest@east');
  });
});

describe('validateRuntimeSelection characterization (pinned before the complexity refactor)', () => {
  const ready = { id: 'runtime', available: true, authStatus: 'ok' as const, modelsSource: 'live' as const, models: [
    { id: 'm-reasoning', label: 'R', reasoning: [{ id: 'high', label: 'High' }] },
    { id: 'm-plain', label: 'P' },
  ] };

  it('refuses an unknown agent with the exact message listing only available agents', () => {
    expect(validateRuntimeSelection({ agents: [ready, { ...ready, id: 'off', available: false }], agentId: 'nope' })).toBe("Unknown or unavailable agent 'nope'. Available agents: runtime.");
  });

  it('refuses unverified credentials with the exact message', () => {
    const { authStatus: _ready, ...unverified } = ready;
    expect(validateRuntimeSelection({ agents: [unverified], agentId: 'runtime' })).toBe("Credentials for 'runtime' are not ready (unverified). Sign in and rescan the chat picker.");
  });

  it('refuses concrete-selection-incapable agents even with no model or effort', () => {
    expect(validateRuntimeSelection({ agents: [{ ...ready, supportsConcreteModelSelection: false }], agentId: 'runtime' })).toBe("Agent 'runtime' cannot pin a concrete starting model.");
  });

  it('accepts no model and no effort on a static fallback catalog', () => {
    expect(validateRuntimeSelection({ agents: [{ ...ready, modelsSource: 'fallback' as const }], agentId: 'runtime' })).toBeNull();
  });

  it('refuses an effort-only pick on a static fallback catalog with the exact message', () => {
    expect(validateRuntimeSelection({ agents: [{ ...ready, modelsSource: 'fallback' as const }], agentId: 'runtime', effort: 'high' })).toBe("Live model catalog for 'runtime' is unavailable. Rescan the chat picker before choosing a model or effort.");
  });

  it('refuses an unknown model with the exact message', () => {
    expect(validateRuntimeSelection({ agents: [ready], agentId: 'runtime', modelId: 'zzz' })).toBe("Unknown model 'zzz' for 'runtime'. Available models: m-reasoning, m-plain.");
  });

  it('accepts the "default" sentinel with no effort even when the default is unresolved', () => {
    expect(validateRuntimeSelection({ agents: [ready], agentId: 'runtime', modelId: 'default' })).toBeNull();
  });

  it('refuses effort on an unresolved default with the exact message', () => {
    expect(validateRuntimeSelection({ agents: [{ ...ready, defaultModelResolution: { status: 'unresolved' as const, reason: 'probe failed' } }], agentId: 'runtime', modelId: 'default', effort: 'high' })).toBe("Default model for 'runtime' is unresolved. Pick a concrete model before choosing effort.");
  });

  it('falls back to agent-wide reasoning options when the model has none', () => {
    expect(validateRuntimeSelection({ agents: [{ ...ready, reasoningOptions: [{ id: 'mid', label: 'Mid' }] }], agentId: 'runtime', modelId: 'm-plain', effort: 'mid' })).toBeNull();
  });

  it('refuses effort with an empty level list when neither the model nor the agent has levels', () => {
    expect(validateRuntimeSelection({ agents: [ready], agentId: 'runtime', modelId: 'm-plain', effort: 'mid' })).toBe("Unknown effort 'mid' for 'runtime'. Available effort levels:  (empty means Default).");
  });

  it('refuses any effort for a reasoning-in-model-id runtime even when the model lists the level', () => {
    expect(validateRuntimeSelection({ agents: [{ ...ready, reasoningInModelId: { levels: [{ id: 'high', label: 'High' }] } }], agentId: 'runtime', modelId: 'm-reasoning', effort: 'high' })).toBe("Unknown effort 'high' for 'runtime'. Available effort levels:  (empty means Default).");
  });
});

describe('modelReasoningOptions shared projection', () => {
  const fallback = [{ id: 'default', label: 'CLI default' }, { id: 'ultra', label: 'Ultra' }];
  const high = { id: 'high', label: 'High' };
  it('keeps the advertised default while narrowing to the selected model, without mutation', () => {
    const model = { reasoning: [high] };
    expect(modelReasoningOptions({ agent: { reasoningOptions: fallback }, model })).toEqual([fallback[0], high]);
    expect(model.reasoning).toEqual([high]);
    expect(fallback).toHaveLength(2);
  });
  it('deduplicates repeated ids and keeps the registry default label', () => {
    expect(modelReasoningOptions({ agent: { reasoningOptions: fallback }, model: { reasoning: [
      { id: 'default', label: 'Model default' }, high, high,
    ] } })).toEqual([fallback[0], high]);
  });
  it('does not invent a default when none is advertised', () => {
    expect(modelReasoningOptions({ agent: { reasoningOptions: [high] }, model: { reasoning: [high] } })).toEqual([high]);
    expect(modelReasoningOptions({ agent: {}, model: {} })).toEqual([]);
  });
  it('falls back for absent model levels, but honors an explicitly empty vocabulary', () => {
    expect(modelReasoningOptions({ agent: { reasoningOptions: fallback }, model: {} })).toEqual(fallback);
    expect(modelReasoningOptions({ agent: { reasoningOptions: fallback }, model: { reasoning: [] } })).toEqual([fallback[0]]);
    expect(modelReasoningOptions({ agent: { reasoningOptions: [high] }, model: { reasoning: [] } })).toEqual([]);
    expect(modelReasoningOptions({ agent: { reasoningOptions: fallback } })).toEqual(fallback);
  });
  it('never offers a second effort flag for suffix-based runtimes', () => {
    expect(modelReasoningOptions({ agent: { reasoningOptions: fallback, reasoningInModelId: { levels: [high] } }, model: { reasoning: [high] } })).toEqual([]);
  });
  it('validates the same default and model-specific vocabulary the picker offers', () => {
    const agent = { id: 'codex', available: true, authStatus: 'ok' as const, modelsSource: 'live' as const,
      reasoningOptions: fallback, models: [{ id: 'gpt-6-astra', label: 'Astra', reasoning: [high] }] };
    for (const effort of ['default', 'high']) expect(validateRuntimeSelection({ agents: [agent], agentId: agent.id, modelId: 'gpt-6-astra', effort })).toBeNull();
    expect(validateRuntimeSelection({ agents: [agent], agentId: agent.id, modelId: 'gpt-6-astra', effort: 'ultra' })).toContain('Unknown effort');
  });
});
