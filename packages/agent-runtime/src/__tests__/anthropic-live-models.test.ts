import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createAnthropicLiveModelCache,
  loadAnthropicLiveModels,
  mergeLiveModels,
  resetAnthropicLiveModelCacheForTesting,
  resolveAnthropicCredential,
} from '../anthropic-live-models.js';
import { setClaudeCodeModelIoForTesting } from '../claude-code-models.js';
import { claudeAgentDef } from '../defs/claude/index.js';
import type { RuntimeModelOption } from '@jini-ai/core/contracts/agents';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';

// These tests stub the global `fetch`, so the default pinned transport is routed back to it.
vi.mock('../providers/connection-guard.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pinnedFetch: ({ url, init }: { url: string; init: RequestInit }) => fetch(url, init),
}));

// Keep the real SSRF guard and model-catalog parser; only DNS is supplied by the fixture.
vi.mock('node:dns', () => ({
  promises: {
    lookup: async (hostname: string) => {
      if (hostname !== 'api.anthropic.com') throw new Error(`ENOTFOUND ${hostname}`);
      return [{ address: '8.8.8.8', family: 4 }];
    },
  },
}));

const FALLBACK: RuntimeModelOption[] = [
  { id: 'default', label: 'Default (CLI config)' },
  { id: 'fable', label: 'Fable (alias)' },
  { id: 'claude-opus-5', label: 'claude-opus-5' },
];

/** The `/v1/models` envelope, trimmed to the two fields `extractAnthropicModels` reads. */
function anthropicCatalog(...ids: string[]): Response {
  return new Response(
    JSON.stringify({ data: ids.map((id) => ({ id, display_name: id.toUpperCase(), type: 'model' })) }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ) as unknown as Response;
}

describe('resolveAnthropicCredential', () => {
  it('reads ANTHROPIC_API_KEY and defaults the base URL', () => {
    expect(resolveAnthropicCredential({ env: { ANTHROPIC_API_KEY: 'sk-test' } })).toEqual({
      apiKey: 'sk-test',
      baseUrl: 'https://api.anthropic.com',
    });
  });

  it('honours an explicit ANTHROPIC_BASE_URL', () => {
    expect(resolveAnthropicCredential({ env: { ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_BASE_URL: 'https://proxy.example.com' } })).toEqual({
      apiKey: 'sk-test',
      baseUrl: 'https://proxy.example.com',
    });
  });

  it('uses an injected default base URL when the env names none', () => {
    expect(resolveAnthropicCredential({ env: { ANTHROPIC_API_KEY: 'sk-test' } }, { defaultBaseUrl: 'https://gateway.example.com' }))
      .toEqual({ apiKey: 'sk-test', baseUrl: 'https://gateway.example.com' });
  });

  it('returns null for an absent or whitespace-only key', () => {
    expect(resolveAnthropicCredential({ env: {} })).toBeNull();
    expect(resolveAnthropicCredential({ env: { ANTHROPIC_API_KEY: '   ' } })).toBeNull();
  });

  // ANTHROPIC_AUTH_TOKEN is a bearer credential; `listProviderModels`' anthropic protocol sends
  // `x-api-key`. Accepting it here would 401 on every detection pass and read as a bad key.
  it('does not accept ANTHROPIC_AUTH_TOKEN as an x-api-key credential', () => {
    expect(resolveAnthropicCredential({ env: { ANTHROPIC_AUTH_TOKEN: 'bearer-token' } })).toBeNull();
  });
});

describe('mergeLiveModels', () => {
  it('keeps the whole fallback list, in order, and appends only new live ids', () => {
    const merged = mergeLiveModels({ fallback: FALLBACK, live: [
      { id: 'claude-opus-5', label: 'CLAUDE-OPUS-5' },
      { id: 'claude-fable-6', label: 'Fable 6' },
    ] });
    expect(merged.map((m) => m.id)).toEqual(['default', 'fable', 'claude-opus-5', 'claude-fable-6']);
    // The fallback's own label wins for an id present in both — the alias rows read as aliases.
    expect(merged.find((m) => m.id === 'claude-opus-5')?.label).toBe('claude-opus-5');
  });

  it('de-duplicates repeats within the live list itself', () => {
    const merged = mergeLiveModels({ fallback: [], live: [{ id: 'a', label: 'A' }, { id: 'a', label: 'A again' }] });
    expect(merged.map((m) => m.id)).toEqual(['a']);
  });
});

describe('loadAnthropicLiveModels', () => {
  beforeEach(() => {
    resetAnthropicLiveModelCacheForTesting();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAnthropicLiveModelCacheForTesting();
  });

  // The "never a gate" invariant, asserted by construction rather than by timing: a `fetch` that
  // throws on ANY call means a passing test proves zero network calls were made, not merely that
  // they were fast.
  it('makes no network call at all when no credential is resolvable', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('no network call should have been attempted');
    });
    await expect(loadAnthropicLiveModels({ env: {}, fallbackModels: FALLBACK })).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps packaged hints out of the account catalog', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(anthropicCatalog('claude-opus-5', 'claude-fable-5-1'));

    const result = await loadAnthropicLiveModels({ env: { ANTHROPIC_API_KEY: 'sk-a' }, fallbackModels: FALLBACK });

    // The old union protected CLI aliases; explicit resolution now preserves aliases separately,
    // while removed live IDs must not be reintroduced from packaged hints.
    expect(result?.map((m) => m.id)).toEqual(['claude-fable-5-1', 'claude-opus-5']);
  });

  it('returns null when the live call fails, so the caller keeps its static list', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"error":{"message":"bad key"}}', { status: 401 }) as unknown as Response,
    );

    await expect(loadAnthropicLiveModels({ env: { ANTHROPIC_API_KEY: 'sk-bad' }, fallbackModels: FALLBACK })).resolves.toBeNull();
  });

  it('returns null for a 200 that carries no models', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(anthropicCatalog());
    await expect(loadAnthropicLiveModels({ env: { ANTHROPIC_API_KEY: 'sk-a' }, fallbackModels: FALLBACK })).resolves.toBeNull();
  });

  it('issues one request for repeated probes inside the TTL window', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => anthropicCatalog('claude-fable-5-1'));

    const env = { ANTHROPIC_API_KEY: 'sk-a' };
    await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 1_000 });
    await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 2_000 });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('an injected cache is isolated from the default cache and from other injected caches', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => anthropicCatalog('claude-fable-5-1'));
    const env = { ANTHROPIC_API_KEY: 'sk-a' };
    const first = createAnthropicLiveModelCache();
    const second = createAnthropicLiveModelCache();

    await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 1_000, cache: first });
    await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 2_000, cache: first });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 2_000, cache: second });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 2_000 });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('re-issues the request once the TTL has elapsed', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => anthropicCatalog('claude-fable-5-1'));

    const env = { ANTHROPIC_API_KEY: 'sk-a' };
    await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 1_000 });
    const refreshed = await loadAnthropicLiveModels({ env, fallbackModels: FALLBACK }, { now: () => 1_000 + 5 * 60_000 + 1 });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // The re-issued call really answered — not a second request whose body was already consumed.
    expect(refreshed?.map((m) => m.id)).toContain('claude-fable-5-1');
  });

  // Two accounts must not share a cache slot: keying on baseUrl alone would serve the first key's
  // catalog to the second.
  it('caches per credential, not per endpoint', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => anthropicCatalog('claude-fable-5-1'));

    await loadAnthropicLiveModels({ env: { ANTHROPIC_API_KEY: 'sk-a' }, fallbackModels: FALLBACK }, { now: () => 1_000 });
    const second = await loadAnthropicLiveModels({ env: { ANTHROPIC_API_KEY: 'sk-b' }, fallbackModels: FALLBACK }, { now: () => 1_000 });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(second?.map((m) => m.id)).toContain('claude-fable-5-1');
  });
});

describe("claudeAgentDef.fetchModels — the def's own resolution order", () => {
  beforeEach(() => {
    resetAnthropicLiveModelCacheForTesting();
    // The credential-free CLI step finds nothing here, so these cases pin the BYOK path exactly as
    // it behaved before that step existed — and no real `claude` is ever spawned by this suite.
    setClaudeCodeModelIoForTesting({ io: { runInitialize: async () => null, readConfigFile: async () => null } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAnthropicLiveModelCacheForTesting();
    setClaudeCodeModelIoForTesting({ io: null });
  });

  it('reaches live discovery when no mmd routes file resolves without adding static hints', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(anthropicCatalog('claude-fable-6-hypothetical'));

    const result = await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: {
      HOME: '/nonexistent-home-for-this-test',
      ANTHROPIC_API_KEY: 'sk-a',
    } });

    expect(result?.map((m) => m.id)).toContain('claude-fable-6-hypothetical');
    expect(result?.map((m) => m.id)).toEqual(['claude-fable-6-hypothetical']);
  });

  it('makes no network call when the agent environment carries no key', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('no network call should have been attempted');
    });

    await claudeAgentDef.fetchModels!({ resolvedBin: 'claude', env: { HOME: '/nonexistent-home-for-this-test' } });

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('loadAnthropicLiveModels through an injected catalog port', () => {
  const key = ['sk', 'ant', 'port', 'fixture'].join('-');
  const env = { ANTHROPIC_API_KEY: key };
  const warnings: string[] = [];
  beforeEach(() => {
    resetAnthropicLiveModelCacheForTesting();
    warnings.length = 0;
    vi.spyOn(console, 'warn').mockImplementation((message: string) => { warnings.push(message); });
  });
  afterEach(() => { vi.restoreAllMocks(); resetAnthropicLiveModelCacheForTesting(); });

  it('passes the resolved credential and a timeout signal to the port and returns its models', async () => {
    const calls: unknown[] = [];
    const listModels = async (required: { baseUrl: string; apiKey: string; protocol: string }, optional: { signal?: AbortSignal } = {}) => {
      calls.push({ ...required, hasSignal: optional.signal instanceof AbortSignal });
      return { ok: true, kind: 'success' as const, latencyMs: 1, models: [{ id: 'claude-live', label: 'Claude Live' }] };
    };
    expect(await loadAnthropicLiveModels({ env, fallbackModels: [] }, { now: () => 0, listModels })).toEqual([{ id: 'claude-live', label: 'Claude Live' }]);
    expect(calls).toEqual([{ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: key, hasSignal: true }]);
  });
  it('a failure keeps the provider detail private and keeps the static list', async () => {
    const listModels = async () => ({ ok: false, kind: 'auth_failed' as const, latencyMs: 1, detail: 'private unrecognized credential' });
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
    expect(await loadAnthropicLiveModels({ env, fallbackModels: [] }, { now: () => 0, listModels, reporter })).toBeNull();
    expect(warnings).toEqual(['[agent-runtime] Could not discover live Claude models (auth_failed). Keeping the static model list. (error ERR-1111-1111-1111-0001)']);
    expect(reports).toHaveLength(1);
  });
  it('a success that carries no models array keeps the static list silently', async () => {
    const listModels = async () => ({ ok: true, kind: 'success' as const, latencyMs: 1 });
    expect(await loadAnthropicLiveModels({ env, fallbackModels: [] }, { now: () => 0, listModels })).toBeNull();
    expect(warnings).toEqual([]);
  });
  it('a port that throws is contained and keeps the static list', async () => {
    const listModels = async () => { throw new Error('socket hang up'); };
    expect(await loadAnthropicLiveModels({ env, fallbackModels: [] }, { now: () => 0, listModels })).toBeNull();
  });
});
