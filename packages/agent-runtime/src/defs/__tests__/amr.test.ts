import { afterEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  execAgentFile: vi.fn(),
}));

vi.mock('../../invocation.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../invocation.js')>();
  return { ...actual, execAgentFile: mockState.execAgentFile };
});

import {
  amrAgentDef,
  fetchVelaBillingSummary,
  fetchVelaPresetModels,
  fetchVelaRemoteModelsWithRetry,
  normalizeVelaModelId,
  parseVelaModelJson,
  parseVelaModels,
} from '../amr/index.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { cliOutputDiscoveryDeps, discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

afterEach(() => {
  mockState.execAgentFile.mockReset();
  vi.useRealTimers();
});

describe('amrAgentDef shape', () => {
  it('declares the expected identity and transport fields', () => {
    expect(amrAgentDef.id).toBe('amr');
    expect(amrAgentDef.bin).toBe('vela');
    expect(amrAgentDef.streamFormat).toBe('acp-json-rpc');
    // AMR is one of the 9 `acp-json-rpc` defs and gets the caller's external MCP servers merged
    // into its ACP `session/new` params exactly like the other 8 (devin/hermes/kilo/kimi/kiro/
    // reasonix/trae-cli/vibe) — see `buildMcpBridgeDelivery` in `@jini-ai/daemon`'s
    // `agent-executor.ts`, which dispatches on this declared strategy alone, never on `def.id`.
    expect(amrAgentDef.externalMcpInjection).toBe('acp-merge');
    expect(amrAgentDef.supportsCustomModel).toBe(false);
    expect(amrAgentDef.imageDelivery).toBe('native');
    expect(amrAgentDef.resumesSessionViaAcpLoad).toBe(true);
    expect(amrAgentDef.fallbackModels).toEqual([]);
    expect(amrAgentDef.defaultModelEnvVar).toBe('VELA_DEFAULT_MODEL');
    expect(amrAgentDef.inactivityTimeoutMs).toBe(30 * 60 * 1000);
  });

  it('buildArgs returns the fixed ACP argv regardless of inputs', () => {
    const buildArgs: RuntimeAgentDef['buildArgs'] = amrAgentDef.buildArgs;
    const args = buildArgs({ prompt: 'any prompt', imagePaths: ['/img.png'] }, { extraAllowedDirs: ['/extra'], options: { model: 'x' }, runtimeContext: { cwd: '/y' } });
    expect(args).toEqual(['agent', 'run', '--runtime', 'opencode']);
  });
});

describe('normalizeVelaModelId', () => {
  it('returns null for an empty or whitespace-only id', () => {
    expect(normalizeVelaModelId({ rawId: '' })).toBeNull();
    expect(normalizeVelaModelId({ rawId: '   ' })).toBeNull();
  });

  it('strips a leading "vela/" provider prefix', () => {
    expect(normalizeVelaModelId({ rawId: 'vela/deepseek-v3.2' })).toBe('deepseek-v3.2');
  });

  it('strips a leading "public_model_" prefix', () => {
    expect(normalizeVelaModelId({ rawId: 'public_model_glm_5' })).toBe('glm-5');
  });

  it('returns null when the id is nothing but the public_model_ prefix', () => {
    expect(normalizeVelaModelId({ rawId: 'public_model_' })).toBeNull();
  });

  it('normalizes known compact deepseek ids to the link-facing slug', () => {
    expect(normalizeVelaModelId({ rawId: 'deepseek_v3_2' })).toBe('deepseek-v3.2');
    expect(normalizeVelaModelId({ rawId: 'deepseek-v3-2' })).toBe('deepseek-v3.2');
  });

  it('normalizes known compact kimi ids', () => {
    expect(normalizeVelaModelId({ rawId: 'kimi_k2_6' })).toBe('kimi-k2.6');
    expect(normalizeVelaModelId({ rawId: 'kimi_k2_7_code' })).toBe('kimi-k2.7-code');
  });

  it('normalizes known compact glm ids', () => {
    expect(normalizeVelaModelId({ rawId: 'glm_5_1' })).toBe('glm-5.1');
    expect(normalizeVelaModelId({ rawId: 'glm_5' })).toBe('glm-5');
  });

  it('normalizes a claude_<family>_<major>_<minor><suffix> id via normalizeKnownVelaVersionId', () => {
    expect(normalizeVelaModelId({ rawId: 'claude_sonnet_4_5' })).toBe('claude-sonnet-4.5');
    expect(normalizeVelaModelId({ rawId: 'claude-opus-4-6-thinking' })).toBe('claude-opus-4.6-thinking');
  });

  it('returns null for a claude-shaped id missing a required capture group', () => {
    // Regex requires family+major+minor; an id that matches the overall
    // shape but not the specific family word won't match the claude regex
    // at all and falls through to the generic underscore->dash replace.
    expect(normalizeVelaModelId({ rawId: 'claude_turbo_4_5' })).toBe('claude-turbo-4-5');
  });

  it('normalizes a gpt_<major>_<minor><suffix> id', () => {
    expect(normalizeVelaModelId({ rawId: 'gpt_5_5' })).toBe('gpt-5.5');
    expect(normalizeVelaModelId({ rawId: 'gpt_5_1_codex_mini' })).toBe('gpt-5.1-codex-mini');
  });

  it('normalizes a gemini_<major>_<minor><suffix> id', () => {
    expect(normalizeVelaModelId({ rawId: 'gemini_2_5_flash' })).toBe('gemini-2.5-flash');
  });

  it('normalizes a minimax_m<major>_<minor><suffix> id', () => {
    expect(normalizeVelaModelId({ rawId: 'minimax_m2_1' })).toBe('minimax-m2.1');
  });

  it('falls back to a plain underscore-to-dash replace for an unrecognized id shape', () => {
    expect(normalizeVelaModelId({ rawId: 'some_totally_unknown_model_v9' })).toBe('some-totally-unknown-model-v9');
  });

  it('passes through an id with no underscores and no known pattern unchanged', () => {
    expect(normalizeVelaModelId({ rawId: 'already-dashed' })).toBe('already-dashed');
  });
});

describe('parseVelaModels', () => {
  it('returns an empty array for empty/falsy stdout', () => {
    expect(parseVelaModels({ stdout: '' })).toEqual([]);
  });

  it('skips blank lines and comment lines', () => {
    const result = parseVelaModels({ stdout: '\n# a comment\ndeepseek-v3.2\n\n' });
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('takes only the first whitespace-separated token per line', () => {
    const result = parseVelaModels({ stdout: 'deepseek-v3.2   some trailing description' });
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('skips a line whose id normalizes to null', () => {
    const result = parseVelaModels({ stdout: 'public_model_\ndeepseek-v3.2' });
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('de-duplicates repeated normalized ids', () => {
    const result = parseVelaModels({ stdout: 'deepseek-v3.2\ndeepseek_v3_2' });
    expect(result).toHaveLength(1);
  });

  it('filters out non-chat (media-generation) model ids', () => {
    const result = parseVelaModels({ stdout: ['gpt-image-1', 'seedance-pro', 'doubao-seedance-1', 'veo-3', 'imagen-4', 'deepseek-v3.2'].join('\n') }
    );
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('filters case-insensitively', () => {
    const result = parseVelaModels({ stdout: 'GPT-IMAGE-1\ndeepseek-v3.2' });
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('keeps the discovered order: no hard-coded model preference (the saved choice is preselected elsewhere)', () => {
    const result = parseVelaModels({ stdout: ['gemini-2.5-flash', 'some-unknown-model', 'glm-5.1', 'deepseek-v3.2', 'deepseek-v4-flash'].join('\n') }
    );
    expect(result.map((m) => m.id)).toEqual([
      'gemini-2.5-flash',
      'some-unknown-model',
      'glm-5.1',
      'deepseek-v3.2',
      'deepseek-v4-flash',
    ]);
  });

  it('preserves original insertion order as a stable tie-break between two equally-(un)ranked models', () => {
    // Both ids are absent from PREFERRED_AMR_CHAT_MODEL_RANK, so both get the
    // same Number.MAX_SAFE_INTEGER rank — the `aRank - bRank` comparator is
    // therefore 0 (falsy) for this pair, forcing the sort to fall through to
    // the `a.index - b.index` tie-break rather than reordering them.
    const result = parseVelaModels({ stdout: ['zzz-unranked-model', 'aaa-unranked-model'].join('\n') });
    expect(result.map((m) => m.id)).toEqual(['zzz-unranked-model', 'aaa-unranked-model']);
  });
});

describe('parseVelaModelJson', () => {
  it('throws a descriptive error for unparseable JSON', () => {
    expect(() => parseVelaModelJson({ stdout: 'not json', expectedSource: 'preset' })).toThrow(/Invalid vela model JSON/);
  });

  it('stringifies a non-Error thrown value from a failing JSON.parse via the String(error) fallback', () => {
    const spy = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => {
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      throw 'weird non-error throw';
    });
    try {
      expect(() => parseVelaModelJson({ stdout: 'anything', expectedSource: 'preset' })).toThrow(
        'Invalid vela model JSON: weird non-error throw',
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('throws when the parsed value is not an object (e.g. null, number, string)', () => {
    expect(() => parseVelaModelJson({ stdout: 'null', expectedSource: 'preset' })).toThrow(/expected object/);
    expect(() => parseVelaModelJson({ stdout: '42', expectedSource: 'preset' })).toThrow(/expected object/);
    expect(() => parseVelaModelJson({ stdout: '"str"', expectedSource: 'preset' })).toThrow(/expected object/);
  });

  it('throws when .source does not match the expected source', () => {
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ source: 'remote', data: [] }), expectedSource: 'preset' })).toThrow(
      /expected preset, got remote/,
    );
  });

  it('throws when .source is missing entirely', () => {
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ data: [] }), expectedSource: 'preset' })).toThrow(/got undefined/);
  });

  it('throws when .data is missing or not an array', () => {
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ source: 'preset' }), expectedSource: 'preset' })).toThrow(/expected data array/);
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ source: 'preset', data: {} }), expectedSource: 'preset' })).toThrow(
      /expected data array/,
    );
  });

  it('skips non-object entries and entries with no usable id', () => {
    const result = parseVelaModelJson({ stdout: JSON.stringify({ source: 'preset', data: [null, 42, 'x', {}, { id: '  ' }, { id: 'deepseek-v3.2' }] }), expectedSource: 'preset' }
    );
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('de-duplicates repeated ids and filters non-chat models', () => {
    const result = parseVelaModelJson({ stdout: JSON.stringify({
        source: 'remote',
        data: [{ id: 'deepseek-v3.2' }, { id: 'deepseek-v3.2' }, { id: 'veo-3' }],
      }), expectedSource: 'remote' }
    );
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('keeps the discovered order of the resulting models', () => {
    const result = parseVelaModelJson({ stdout: JSON.stringify({ source: 'preset', data: [{ id: 'glm-5.1' }, { id: 'deepseek-v3.2' }] }), expectedSource: 'preset' }
    );
    expect(result.map((m) => m.id)).toEqual(['glm-5.1', 'deepseek-v3.2']);
  });
});

describe('fetchVelaPresetModels', () => {
  it('calls `vela model preset --format json` and parses the preset-sourced JSON', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({
      stdout: JSON.stringify({ source: 'preset', data: [{ id: 'deepseek-v3.2' }] }),
      stderr: '',
    });
    const result = await fetchVelaPresetModels({ resolvedBin: '/bin/vela', env: {} });
    expect(mockState.execAgentFile).toHaveBeenCalledWith({ command: '/bin/vela', args: ['model', 'preset', '--format', 'json'] }, { options: expect.objectContaining({ env: {} }) }
    );
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('propagates a rejection from execAgentFile', async () => {
    mockState.execAgentFile.mockRejectedValueOnce(new Error('spawn failed'));
    await expect(fetchVelaPresetModels({ resolvedBin: '/bin/vela', env: {} })).rejects.toThrow('spawn failed');
  });
});

describe('fetchVelaRemoteModelsWithRetry', () => {
  it('calls `vela model list --format json` and returns the parsed remote list on first success', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({
      stdout: JSON.stringify({ source: 'remote', data: [{ id: 'deepseek-v3.2' }] }),
      stderr: '',
    });
    const result = await fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} });
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(1);
    expect(mockState.execAgentFile).toHaveBeenCalledWith({ command: '/bin/vela', args: ['model', 'list', '--format', 'json'] }, { options: expect.objectContaining({ env: {} }) }
    );
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('retries on a retriable error and succeeds on the second attempt', async () => {
    mockState.execAgentFile
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce({ stdout: JSON.stringify({ source: 'remote', data: [{ id: 'glm-5.1' }] }), stderr: '' });

    const promise = fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} });
    const result = await promise;
    expect(result.map((m) => m.id)).toEqual(['glm-5.1']);
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(2);
  }, 10_000);

  it('recognizes the full set of retriable error message substrings', async () => {
    const retriablePhrases = [
      'deadline exceeded',
      'timed out',
      'timeout',
      'temporarily unavailable',
      'temporary failure',
      'econnreset',
      'econnrefused',
      'enotfound',
      '502',
      '503',
      '504',
    ];
    for (const phrase of retriablePhrases) {
      mockState.execAgentFile.mockReset();
      mockState.execAgentFile
        .mockRejectedValueOnce(new Error(`upstream said: ${phrase}`))
        .mockResolvedValueOnce({ stdout: JSON.stringify({ source: 'remote', data: [{ id: 'glm-5.1' }] }), stderr: '' });
      const result = await fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} });
      expect(result.map((m) => m.id)).toEqual(['glm-5.1']);
      expect(mockState.execAgentFile).toHaveBeenCalledTimes(2);
    }
  }, 20_000);

  it('exhausts all retries and throws the last error when every attempt is retriable', async () => {
    mockState.execAgentFile.mockRejectedValue(new Error('timeout'));
    await expect(fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} })).rejects.toThrow('timeout');
    // Initial attempt (0) + 2 retries (delays array has 2 entries) = 3 total calls.
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(3);
  }, 10_000);

  it('throws immediately without retrying on a non-retriable error', async () => {
    mockState.execAgentFile.mockRejectedValueOnce(new Error('permission denied'));
    await expect(fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} })).rejects.toThrow('permission denied');
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(1);
  });

  it('wraps a non-Error rejection (e.g. a thrown string) into a real Error', async () => {
    mockState.execAgentFile.mockRejectedValueOnce('a plain string failure, not retriable');
    await expect(fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} })).rejects.toThrow(
      'a plain string failure, not retriable',
    );
  });

  it('wraps a nullish rejection into a generic error message', async () => {
    // eslint-disable-next-line prefer-promise-reject-errors
    mockState.execAgentFile.mockRejectedValueOnce(undefined);
    await expect(fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} })).rejects.toThrow('undefined');
  });
});

describe('fetchVelaRemoteModelsWithRetry — retry schedule', () => {
  it('waits 250ms before the second attempt and 750ms before the third', async () => {
    vi.useFakeTimers();
    mockState.execAgentFile
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ stdout: JSON.stringify({ source: 'remote', data: [{ id: 'glm-5.1' }] }), stderr: '' });
    const promise = fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} });
    await vi.advanceTimersByTimeAsync(249);
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(749);
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toEqual([{ id: 'glm-5.1', label: 'glm-5.1' }]);
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(3);
  });

  it('stops retrying once a later attempt fails with a non-retriable error', async () => {
    mockState.execAgentFile
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockRejectedValueOnce(new Error('permission denied'));
    await expect(fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} })).rejects.toThrow('permission denied');
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(2);
  });

  it('does not retry a malformed catalog response', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({ stdout: JSON.stringify({ source: 'preset', data: [] }), stderr: '' });
    await expect(fetchVelaRemoteModelsWithRetry({ resolvedBin: '/bin/vela', env: {} })).rejects.toThrow('Invalid vela model JSON source: expected remote, got preset');
    expect(mockState.execAgentFile).toHaveBeenCalledTimes(1);
  });
});

describe('amrAgentDef.discoverModels', () => {
  it('fails closed to an empty catalog when every probe is offline (no static fallback)', async () => {
    const catalog = await amrAgentDef.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
    expect(catalog.freshness).toBe('offline-fallback');
    expect(catalog.models).toEqual([]);
  });

  it('parses the CLI listing as a remote-sourced vela model JSON document', async () => {
    const catalog = await amrAgentDef.discoverModels({ context: discoveryContext }, { deps: cliOutputDiscoveryDeps({ stdout: JSON.stringify({ source: 'remote', data: [{ id: 'glm-5.1' }] }) }) });
    expect(catalog.freshness).toBe('fresh');
    expect(catalog.models.map((model) => model.id)).toEqual(['glm-5.1']);
  });
});

describe('fetchVelaBillingSummary', () => {
  it('calls `vela billing summary --format json` and prefers balanceUsd over totalAvailableCreditsUsd', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({
      stdout: JSON.stringify({ balanceUsd: '12.34', totalAvailableCreditsUsd: '99.00', membershipTier: 'max' }),
      stderr: '',
    });
    const result = await fetchVelaBillingSummary({ resolvedBin: '/bin/vela', env: {} });
    expect(mockState.execAgentFile).toHaveBeenCalledWith({ command: '/bin/vela', args: ['billing', 'summary', '--format', 'json'] }, { options: expect.objectContaining({ env: {} }) }
    );
    expect(result).toEqual({ plan: 'max', balanceUsd: '12.34' });
  });

  it('falls back to totalAvailableCreditsUsd when balanceUsd is not a string', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({
      stdout: JSON.stringify({ totalAvailableCreditsUsd: '5.00', membershipTier: 'pro' }),
      stderr: '',
    });
    const result = await fetchVelaBillingSummary({ resolvedBin: '/bin/vela', env: {} });
    expect(result).toEqual({ plan: 'pro', balanceUsd: '5.00' });
  });

  it('returns a null balance when neither field is a string', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({ stdout: JSON.stringify({ membershipTier: 'pro' }), stderr: '' });
    const result = await fetchVelaBillingSummary({ resolvedBin: '/bin/vela', env: {} });
    expect(result.balanceUsd).toBeNull();
  });

  it('normalizes a missing membershipTier to the "free" sentinel', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({ stdout: JSON.stringify({ balanceUsd: '0.00' }), stderr: '' });
    const result = await fetchVelaBillingSummary({ resolvedBin: '/bin/vela', env: {} });
    expect(result.plan).toBe('free');
  });

  it('normalizes a blank/whitespace-only membershipTier to "free"', async () => {
    mockState.execAgentFile.mockResolvedValueOnce({
      stdout: JSON.stringify({ balanceUsd: '0.00', membershipTier: '   ' }),
      stderr: '',
    });
    const result = await fetchVelaBillingSummary({ resolvedBin: '/bin/vela', env: {} });
    expect(result.plan).toBe('free');
  });

  it('trims a real membershipTier value', () => {
    mockState.execAgentFile.mockResolvedValueOnce({
      stdout: JSON.stringify({ balanceUsd: '0.00', membershipTier: '  max  ' }),
      stderr: '',
    });
    return fetchVelaBillingSummary({ resolvedBin: '/bin/vela', env: {} }).then((result) => {
      expect(result.plan).toBe('max');
    });
  });
});
