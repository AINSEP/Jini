import { shortModelLabel as compactModelLabel } from '../model-labels.js';
import { concreteModelOptions } from '@jini-ai/agent-runtime/model-selection';
import { describe, expect, it } from 'vitest';
import { configuredPickerModel, friendlyModelLabel, pickerCatalogNote, pickerModelLabel, pickerModelValue, shortModelLabel } from '../model-options.js';
import { defaultChatPaneSelection, resolveChatPaneSelection } from '../rules.js';
import type { ChatPaneAgent } from '../types.js';
const agent: ChatPaneAgent = { id: 'codex', name: 'Codex', available: true,
  models: [{ id: 'default', label: 'Default (CLI config)' }, { id: 'gpt-new', label: 'GPT New', identityKind: 'concrete' }, { id: 'gpt-other', label: 'GPT Other' }],
  modelCatalog: { source: 'cli', freshness: 'fresh', fetchedAt: '2026-10-06T00:00:00.000Z', expiresAt: '2026-10-06T00:15:00.000Z', coverage: 'account', launchFingerprint: 'scope' },
  defaultModelResolution: { status: 'resolved', id: 'gpt-other', source: 'config-file', resolvedAt: '2026-10-06T00:00:00.000Z', launchFingerprint: 'scope' } };
describe('concrete starting-model choices', () => {
  it('offers models discovered from history', () => {
    const observed: ChatPaneAgent = { ...agent, modelCatalog: { ...agent.modelCatalog!, source: 'history', coverage: 'observed' } };
    expect(pickerModelLabel(observed, 'gpt-new')).toBe('GPT New');
  });
  it('translates picker copy through the host locale without translating model names or timestamps', () => {
    // Chat supports arbitrary host locales through I18nAdapter, with no packaged dictionaries.
    const dictionaries = {
      es: { 'Choose model': 'Elegir modelo', Cached: 'En caché', 'Suggested models': 'Modelos sugeridos' },
      ja: { 'Choose model': 'モデルを選択', Cached: 'キャッシュ', 'Suggested models': 'おすすめのモデル' },
    };
    for (const dictionary of Object.values(dictionaries)) {
      const t = (key: string) => dictionary[key as keyof typeof dictionary] || key;
      expect(pickerModelLabel(undefined, undefined, t)).toBe(dictionary['Choose model']);
      expect(pickerModelLabel({ ...agent, defaultModelResolution: { status: 'unresolved', reason: 'missing' } }, undefined, t)).toBe(dictionary['Choose model']);
      expect(pickerModelLabel(agent, 'gpt-new', t)).toBe('GPT New');
      expect(pickerCatalogNote({ ...agent, modelCatalog: { ...agent.modelCatalog!, freshness: 'stale' } }, t)).toBe(`${dictionary.Cached} · 2026-10-06T00:00:00.000Z`);
      expect(pickerCatalogNote({ ...agent, modelCatalog: { ...agent.modelCatalog!, freshness: 'offline-fallback' } }, t)).toBe(dictionary['Suggested models']);
      expect(pickerCatalogNote({ id: 'host', name: 'Host', models: agent.models! }, t)).toBe(dictionary['Suggested models']);
    }
  });
  it('preselects the CLI configured concrete entry using its display name without a Default prefix', () => {
    expect(defaultChatPaneSelection({ agent })).toEqual({ agentId: 'codex', model: 'gpt-other' });
    expect(configuredPickerModel(agent)).toBe('gpt-other');
    expect(pickerModelLabel(agent, 'default')).toBe('GPT Other');
    expect(concreteModelOptions(agent).map((row) => row.id)).toEqual(['gpt-new', 'gpt-other']);
  });
  it('uses the id when no catalog display name exists', () => {
    expect(pickerModelLabel({ ...agent, models: [] })).toBe('gpt-other');
  });
  it('keeps each live Claude concrete id in its first position with its human label', () => {
    // The CLI default arrives before the alias and concrete rows that carry its display name.
    const claude: ChatPaneAgent = { ...agent, id: 'claude', name: 'Claude', models: [
      { id: 'claude-opus-5-5', label: 'claude-opus-5-5', identityKind: 'concrete' },
      { id: 'opus', label: 'Opus 5.5', identityKind: 'alias', resolvedId: 'claude-opus-5-5' },
      { id: 'claude-opus-5-5', label: 'Opus 5.5', identityKind: 'concrete' },
      { id: 'fable', label: 'Fable 5.1', identityKind: 'alias', resolvedId: 'claude-fable-5-1' },
      { id: 'claude-fable-5-1', label: 'Fable 5.1', identityKind: 'concrete' },
      { id: 'sonnet', label: 'Sonnet 5.5', identityKind: 'alias', resolvedId: 'claude-sonnet-5-5' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', identityKind: 'concrete' },
    ], defaultModelResolution: { status: 'resolved', id: 'claude-opus-5-5', source: 'cli', resolvedAt: '2026-10-06T00:00:00.000Z', launchFingerprint: 'scope' } };
    claude.models!.forEach(Object.freeze);
    Object.freeze(claude.models);
    expect(concreteModelOptions(claude).map(row => ({ id: row.id, label: row.label }))).toEqual([
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-fable-5-1', label: 'Fable 5.1' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    ]);
    expect(pickerModelLabel(claude, 'default')).toBe('Opus 5.5');
    expect(defaultChatPaneSelection({ agent: claude })).toEqual({ agentId: 'claude', model: 'claude-opus-5-5' });
    const { defaultModelResolution: _defaultModelResolution, ...claudeWithoutDefault } = claude;
    expect(defaultChatPaneSelection({ agent: claudeWithoutDefault })).toEqual({ agentId: 'claude', model: 'claude-opus-5-5' });
    expect(pickerModelValue(claude, 'default')).toBe('claude-opus-5-5');
    for (const model of ['claude-opus-5-5', 'claude-fable-5-1', 'claude-sonnet-5-5']) {
      expect(pickerModelValue(claude, model)).toBe(model);
      expect(resolveChatPaneSelection({ agents: [claude], requested: { agentId: 'claude', model } })).toEqual({ agentId: 'claude', model });
    }
    expect(resolveChatPaneSelection({ agents: [claude], requested: { agentId: 'claude', model: 'unknown' } })).toEqual({ agentId: 'claude', model: 'claude-opus-5-5' });
  });
  it('keeps a human label when a later duplicate has only the raw id', () => {
    const humanFirst = { ...agent, models: [
      { id: 'gpt-other', label: 'GPT Other' },
      { id: 'gpt-other', label: 'gpt-other' },
    ] };
    expect(concreteModelOptions(humanFirst).map(row => ({ id: row.id, label: row.label }))).toEqual([
      { id: 'gpt-other', label: 'GPT Other' },
    ]);
  });
  it('never upgrades a raw-id label to a legacy Default label from a duplicate', () => {
    const legacyDuplicate = { ...agent, models: [
      { id: 'gpt-other', label: 'gpt-other' },
      { id: 'gpt-other', label: 'Default (recommended)' },
      { id: 'default', label: 'Recommended', resolvedId: 'gpt-other' },
    ] };
    expect(concreteModelOptions(legacyDuplicate).map(row => ({ id: row.id, label: row.label }))).toEqual([
      { id: 'gpt-other', label: 'gpt-other' },
    ]);
    expect(pickerModelLabel(legacyDuplicate, 'default')).toBe('gpt-other');
  });
  it('replaces legacy Default labels with the resolved concrete ID', () => {
    const legacy = { ...agent, models: [
      { id: 'default', label: 'Default (recommended)', resolvedId: 'gpt-other' },
      { id: 'gpt-new', label: 'Default (CLI config)' },
    ] };
    expect(concreteModelOptions(legacy).map(row => ({ id: row.id, label: row.label }))).toEqual([
      { id: 'gpt-other', label: 'gpt-other' }, { id: 'gpt-new', label: 'gpt-new' },
    ]);
    expect(pickerModelLabel(legacy, 'default')).toBe('gpt-other');
  });
  it('does not offer unresolved aliases or routing modes and falls back only to concrete options', () => {
    const routed: ChatPaneAgent = { ...agent, models: [{ id: 'auto', label: 'Auto', identityKind: 'routing-mode' }, { id: 'adaptive', label: 'Adaptive' }, { id: 'sonnet', label: 'Sonnet', identityKind: 'alias' }], defaultModelResolution: { status: 'unresolved', selectionId: 'auto', reason: 'No concrete evidence' } };
    expect(concreteModelOptions(routed)).toEqual([]);
    expect(defaultChatPaneSelection({ agent: routed })).toEqual({ agentId: 'codex' });
    expect(pickerModelLabel(routed)).toBe('Choose model');
    expect(defaultChatPaneSelection({ agent: { ...routed, models: [{ id: 'gpt-new', label: 'GPT New' }] } })).toEqual({ agentId: 'codex', model: 'gpt-new' });
    expect(concreteModelOptions({ ...routed, models: [{ id: 'opus[1m]', label: 'Unresolved variant' }] })).toEqual([]);
  });
  it('resolves alias options to the concrete ID that is passed in selection', () => {
    const aliased = { ...agent, models: [{ id: 'opus', label: 'Claude Opus New', identityKind: 'alias' as const, resolvedId: 'claude-opus-new' }] };
    expect(concreteModelOptions(aliased).map((row) => row.id)).toEqual(['gpt-other', 'claude-opus-new']);
    expect(resolveChatPaneSelection({ agents: [aliased], requested: { agentId: 'codex', model: 'claude-opus-new' } })).toEqual({ agentId: 'codex', model: 'claude-opus-new' });
  });
  it('shows freshness separately from the exact model name', () => {
    expect(pickerCatalogNote(agent)).toBeUndefined();
    expect(pickerCatalogNote({ ...agent, modelCatalog: { ...agent.modelCatalog!, freshness: 'stale' } })).toBe('Cached · 2026-10-06T00:00:00.000Z');
    expect(pickerCatalogNote({ ...agent, modelCatalog: { ...agent.modelCatalog!, freshness: 'offline-fallback' } })).toBe('Suggested models');
  });
  it('does not select the retired CLI from an old browser snapshot', () => {
    expect(resolveChatPaneSelection({ agents: [{ id: 'gemini', name: 'Retired' }, agent], requested: { agentId: 'gemini' } })).toEqual({ agentId: 'codex', model: 'gpt-other' });
  });
  it('hides public model IDs that cannot pin the built-in agent', () => {
    expect(concreteModelOptions({ ...agent, supportsConcreteModelSelection: false })).toEqual([]);
  });
});
describe('shortModelLabel (composer bar)', () => {
  it('drops the vendor word the agent icon already shows', () => {
    expect(shortModelLabel({ label: 'GPT-6.1-Sol', agentId: 'codex' })).toBe('6.1 Sol');
    expect(shortModelLabel({ label: 'Gemini 4 Argon High', agentId: 'antigravity' })).toBe('4 Argon High');
    expect(shortModelLabel({ label: 'Claude Sonnet 5', agentId: 'claude' })).toBe('Sonnet 5');
    expect(shortModelLabel({ label: 'Opus 5.5', agentId: 'claude' })).toBe('Opus 5.5');
  });
  it('prettifies a raw id with no catalog label, dotting dash-separated version digits', () => {
    expect(shortModelLabel({ label: 'claude-opus-5-5', agentId: 'claude' })).toBe('Opus 5.5');
    expect(shortModelLabel({ label: 'claude-opus-5-5[1m]', agentId: 'claude' })).toBe('Opus 5.5');
    expect(shortModelLabel({ label: 'claude-haiku-4-5-20251001', agentId: 'claude' })).toBe('Haiku 4.5');
    expect(shortModelLabel({ label: 'gpt-6-astra', agentId: 'codex' })).toBe('6 Astra');
    expect(shortModelLabel({ label: 'anthropic/claude-sonnet-5', agentId: 'opencode' })).toBe('Claude Sonnet 5');
  });
  it('keeps the vendor word for an agent whose icon does not convey it', () => {
    expect(shortModelLabel({ label: 'GPT-6.1-Sol', agentId: 'cursor-agent' })).toBe('GPT-6.1-Sol');
    expect(shortModelLabel({ label: 'gpt-6-astra' })).toBe('GPT 6 Astra');
    expect(shortModelLabel({ label: 'Gemini', agentId: 'antigravity' })).toBe('Gemini');
  });
  it('keeps a long name whole, leaving the cut to the space the bar has', () => {
    expect(shortModelLabel({ label: 'Gemini 4 Argon Ultra Thinking High', agentId: 'antigravity' }))
      .toBe('4 Argon Ultra Thinking High');
    expect(shortModelLabel({ label: 'Choose model' })).toBe('Choose model');
  });
  it('drops the routing prefix inside a display name, so the model itself comes first', () => {
    expect(shortModelLabel({ label: 'opencode · opencode/coverage-free · no app tools', agentId: 'opencode' }))
      .toBe('opencode · coverage-free · no app tools');
    expect(shortModelLabel({ label: 'openrouter/meta-llama/llama-4:free', agentId: 'opencode' })).toBe('llama-4:free');
    expect(shortModelLabel({ label: 'Fast/Cheap (and / or)' })).toBe('Fast/Cheap (and / or)');
  });
});

describe('compactModelLabel (composer bar)', () => {
  it('drops the vendor word the agent icon already shows', () => {
    expect(compactModelLabel({ label: 'GPT-6.1-Sol', agentId: 'codex' })).toBe('6.1 Sol');
    expect(compactModelLabel({ label: 'Gemini 4 Argon High', agentId: 'antigravity' })).toBe('4 Argon Hi…');
    expect(compactModelLabel({ label: 'Claude Sonnet 5', agentId: 'claude' })).toBe('Sonnet 5');
    expect(compactModelLabel({ label: 'Opus 5.5', agentId: 'claude' })).toBe('Opus 5.5');
  });
  it('prettifies a raw id with no catalog label, dotting dash-separated version digits', () => {
    expect(compactModelLabel({ label: 'claude-opus-5-5', agentId: 'claude' })).toBe('Opus 5.5');
    expect(compactModelLabel({ label: 'claude-opus-5-5[1m]', agentId: 'claude' })).toBe('Opus 5.5');
    expect(compactModelLabel({ label: 'claude-haiku-4-5-20251001', agentId: 'claude' })).toBe('Haiku 4.5');
    expect(compactModelLabel({ label: 'gpt-6-astra', agentId: 'codex' })).toBe('6 Astra');
    expect(compactModelLabel({ label: 'anthropic/claude-sonnet-5', agentId: 'opencode' })).toBe('Sonnet 5');
  });
  it('keeps the vendor word for an agent whose icon does not convey it', () => {
    expect(compactModelLabel({ label: 'GPT-6.1', agentId: 'cursor-agent' })).toBe('GPT-6.1');
    expect(compactModelLabel({ label: 'gpt-6-sol' })).toBe('GPT 6 Sol');
    expect(compactModelLabel({ label: 'Gemini', agentId: 'antigravity' })).toBe('Gemini');
  });
  it('drops the provider route, so the bar names the model', () => {
    expect(compactModelLabel({ label: 'openai / gpt-5.2' })).toBe('GPT 5.2');
    expect(compactModelLabel({ label: 'openrouter/openai/gpt-5.2', agentId: 'opencode' })).toBe('GPT 5.2');
  });
  it('gives up the vendor word before cutting the model', () => {
    expect(compactModelLabel({ label: 'GPT-6.1-Sol', agentId: 'cursor-agent' })).toBe('6.1 Sol');
    expect(compactModelLabel({ label: 'Claude Opus 5.5', agentId: 'opencode' })).toBe('Opus 5.5');
  });
  it('shows a 10 character name whole and cuts a longer one after 10', () => {
    expect(compactModelLabel({ label: 'Sonnet 5.6', agentId: 'claude' })).toBe('Sonnet 5.6');
    const capped = compactModelLabel({ label: 'Gemini 4 Argon Ultra Thinking High', agentId: 'antigravity' });
    expect(capped).toBe('4 Argon Ul…');
    expect(capped).toHaveLength(11);
    expect(compactModelLabel({ label: 'Choose model' })).toBe('Choose model');
    expect(compactModelLabel({ label: 'gpt-6-astra' })).toBe('6 Astra');
    expect(compactModelLabel({ label: 'Model ABC🌙 Plus' })).toBe('Model ABC🌙…');
  });
});

// Demo practice run (2026-11-02): the picker first listed raw ids ("claude-sonnet-5-5") under an
// "Suggested models" note while the host was still probing for the live list.
describe('model picker before the live list arrives', () => {
  it.each([
    ['claude-opus-5-5', 'Claude Opus 5.5'],
    ['gpt-6.1-sol', 'GPT 6.1 Sol'],
    // A date or context suffix stays, so two exact ids never share one name.
    ['claude-haiku-4-5-20251001', 'Claude Haiku 4.5 20251001'],
    ['gpt-6-astra[1m]', 'GPT 6 Astra [1m]'],
    // A routing prefix names a different exact model; it is left as the id.
    ['anthropic/claude-sonnet-5', 'anthropic/claude-sonnet-5'],
    ['Opus 5.5', 'Opus 5.5'],
    ['Fable (alias)', 'Fable (alias)'],
  ])('names %s as %s', (label, expected) => {
    expect(friendlyModelLabel({ label })).toBe(expected);
  });

  it('says nothing about an offline fallback while the host is still probing', () => {
    const pending: ChatPaneAgent = { ...agent, discoveryPending: true, modelCatalog: { ...agent.modelCatalog!, freshness: 'offline-fallback' } };
    expect(pickerCatalogNote(pending)).toBeUndefined();
    expect(pickerCatalogNote({ id: 'host', name: 'Host', models: agent.models!, discoveryPending: true })).toBeUndefined();
    expect(pickerCatalogNote({ ...pending, modelCatalog: { ...pending.modelCatalog!, freshness: 'stale' } })).toBe('Cached · 2026-10-06T00:00:00.000Z');
    expect(pickerCatalogNote({ ...pending, discoveryPending: false })).toBe('Suggested models');
  });
});

describe('a saved model the pane did not list', () => {
  const claude: ChatPaneAgent = { ...agent, id: 'claude', supportsCustomModel: true, models: [
    { id: 'sonnet', label: 'Sonnet', identityKind: 'alias', resolvedId: 'claude-sonnet-5' },
    { id: 'claude-opus-5', label: 'Opus', identityKind: 'concrete' },
  ] };
  it('opens on a saved alias as its resolved model and on a saved typed id as itself', () => {
    expect(resolveChatPaneSelection({ agents: [claude], requested: { agentId: 'claude', model: 'sonnet' } }).model).toBe('claude-sonnet-5');
    expect(resolveChatPaneSelection({ agents: [claude], requested: { agentId: 'claude', model: 'claude-opus-4-8' } }).model).toBe('claude-opus-4-8');
  });
  it('tells apart two models published under one name', () => {
    const twins: ChatPaneAgent = { id: 'pi', name: 'Pi', available: true, models: [{ id: 'a/model-1', label: 'Model 1' }, { id: 'b/model-1', label: 'Model 1' }] };
    expect(concreteModelOptions(twins).map(row => row.label)).toEqual(['Model 1 (a/model-1)', 'Model 1 (b/model-1)']);
  });
});

it('accepts a host-supported retired id while respecting availability', () => {
  const custom = { id: 'gemini', name: 'Custom', includeRetiredAgent: true };
  const requested = { agentId: custom.id };
  expect(resolveChatPaneSelection({ agents: [custom, agent], requested }).agentId).toBe(custom.id);
  expect(resolveChatPaneSelection({ agents: [{ ...custom, available: false }, agent], requested }).agentId).toBe(agent.id);
});

it('keeps the saved model label distinct in flexible and compact pickers', () => {
  const model = { label: 'Saved model', agentId: 'agent' };
  expect(shortModelLabel(model)).toBe('Saved model');
  expect(compactModelLabel(model)).toBe("Saved mode…"); // at most 10 characters are shown
});
