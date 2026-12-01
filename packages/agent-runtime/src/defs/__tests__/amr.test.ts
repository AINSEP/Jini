import { describe, expect, it, vi } from 'vitest';

import {
  amrAgentDef,
  parseVelaModelJson,
} from '../amr/index.js';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { cliOutputDiscoveryDeps, discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';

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

describe('parseVelaModelJson', () => {
  it('throws a descriptive error for unparseable JSON', () => {
    expect(() => parseVelaModelJson({ stdout: 'not json' })).toThrow(/Invalid vela model JSON/);
  });

  it('stringifies a non-Error thrown value from a failing JSON.parse via the String(error) fallback', () => {
    const spy = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => {
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      throw 'weird non-error throw';
    });
    try {
      expect(() => parseVelaModelJson({ stdout: 'anything' })).toThrow(
        'Invalid vela model JSON: weird non-error throw',
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('throws when the parsed value is not an object (e.g. null, number, string)', () => {
    expect(() => parseVelaModelJson({ stdout: 'null' })).toThrow(/expected object/);
    expect(() => parseVelaModelJson({ stdout: '42' })).toThrow(/expected object/);
    expect(() => parseVelaModelJson({ stdout: '"str"' })).toThrow(/expected object/);
  });

  it('throws when .source does not match the expected source', () => {
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ source: 'preset', data: [] }) })).toThrow(
      /expected remote, got preset/,
    );
  });

  it('throws when .source is missing entirely', () => {
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ data: [] }) })).toThrow(/got undefined/);
  });

  it('throws when .data is missing or not an array', () => {
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ source: 'remote' }) })).toThrow(/expected data array/);
    expect(() => parseVelaModelJson({ stdout: JSON.stringify({ source: 'remote', data: {} }) })).toThrow(
      /expected data array/,
    );
  });

  it('skips non-object entries and entries with no usable id', () => {
    const result = parseVelaModelJson({ stdout: JSON.stringify({ source: 'remote', data: [null, 42, 'x', {}, { id: '  ' }, { id: 'deepseek-v3.2' }] }) }
    );
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('de-duplicates repeated ids and filters non-chat models', () => {
    const result = parseVelaModelJson({ stdout: JSON.stringify({
        source: 'remote',
        data: [{ id: 'deepseek-v3.2' }, { id: 'deepseek-v3.2' }, { id: 'veo-3' }, { id: 'VEO-3' }, { id: 'GPT-IMAGE-2' }, { id: 'Seedance-2' }, { id: 'DOUBAO-SEEDANCE-2' }, { id: 'Imagen-4' }],
      }) }
    );
    expect(result.map((m) => m.id)).toEqual(['deepseek-v3.2']);
  });

  it('keeps the discovered order of the resulting models', () => {
    const result = parseVelaModelJson({ stdout: JSON.stringify({ source: 'remote', data: [{ id: 'glm-5.1' }, { id: 'deepseek-v3.2' }] }) }
    );
    expect(result.map((m) => m.id)).toEqual(['glm-5.1', 'deepseek-v3.2']);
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
