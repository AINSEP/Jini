import { definePack } from '@jini-ai/core';
import { createPluginContributionRegistry } from '@jini-ai/plugins/host';
import { expect, it, vi } from 'vitest';
import { attachGlue, type GlueAttachmentOptions } from '../attach-glue.js';

const tool = { name: 'lookup', description: 'Lookup', inputSchema: { type: 'object' }, handler: () => null };
function fixture() {
  const history: string[] = [];
  const register = vi.fn();
  const options: GlueAttachmentOptions = {
    manifest: {
      id: 'sample', version: '1.0.0', sdkRange: '^1', capabilities: ['tools.register', 'events.subscribe'],
      attachments: [{ callSite: 'first' }, { callSite: 'second' }], contributes: { tools: ['lookup'] },
    },
    vocabulary: { capabilities: ['tools.register', 'events.subscribe', 'extra'], callSites: ['first', 'second'] },
    registry: createPluginContributionRegistry({}),
    featureId: 'sample',
    activation: {
      profile: { id: 'local-daemon-v1', activation: 'all-permitted', grants: ['net:egress'] },
      features: [{ id: 'sample', provides: ['net:egress'], compose: () => ({
        pack: definePack({ name: 'sample', deps: [], services: () => ({}) }),
      }) }],
    },
    pluginSdkBinding: {
      hookIds: [], beforeSaveHook: 'save', hookSemantics: {}, runtimeSdkVersion: '1.0.0',
      readDefinedPlugin: () => null, buildSdk: ({ sdk }) => sdk, definePlugin: definition => ({ definition }),
    },
    bind({ defer }) {
      defer(() => history.push('unbind'));
      return {
        coreDeps: { getCurrentEntry: () => ({ workspaceId: 'ws', ext: {} }), writeExtField: vi.fn(), attachFilter: vi.fn() },
        delegates: { 'events.subscribe': register, extra: register },
      };
    },
    setup({ sdk, capabilities }) {
      sdk.tools.add(tool);
      capabilities['events.subscribe']!({});
      expect(() => capabilities.extra!({})).toThrow();
    },
    callSites: {
      first: ({ defer }) => { defer(() => history.push('first')); },
      second: ({ defer }) => { defer(() => history.push('second')); },
    },
  };
  return { options, register, history };
}

it('admits a sealed generation and detaches once in reverse order', async () => {
  const { options, history, register } = fixture();
  let late!: Parameters<GlueAttachmentOptions['setup']>[0];
  const handle = await attachGlue({ ...options, setup(input) { late = input; return options.setup(input); } });
  expect(options.registry.list({})[0]?.tools[0]?.name).toBe('lookup');
  await Promise.all([handle.detach(), handle.detach()]);
  expect(history).toEqual(['second', 'first', 'unbind']);
  expect(options.registry.list({})).toEqual([]);
  expect(() => late.sdk.tools.add(tool)).toThrow(/sealed/);
  expect(() => late.capabilities['events.subscribe']!({})).toThrow(/sealed/);
  expect(() => late.defer(register)).toThrow(/sealed/);
  expect(register).toHaveBeenCalledOnce();
});

it('validates vocabulary, SDK compatibility, wiring and feature policy before binding', async () => {
  const { options, history } = fixture();
  await expect(attachGlue({ ...options, vocabulary: { ...options.vocabulary, capabilities: [] } })).rejects.toThrow('CAPABILITY_UNKNOWN');
  await expect(attachGlue({ ...options, manifest: { ...options.manifest, sdkRange: '^2' } })).rejects.toThrow('SDK_RANGE');
  await expect(attachGlue({ ...options, callSites: {} })).rejects.toThrow('UNWIRED');
  await expect(attachGlue({ ...options, activation: { ...options.activation, capabilities: { 'net:egress': false } } })).rejects.toThrow('Inactive');
  expect(history).toEqual([]);
});

it('seals failed setup and unwinds a rejected publication', async () => {
  const { options, history } = fixture();
  let retry!: () => void;
  await expect(attachGlue({ ...options, setup({ sdk }) {
    retry = () => sdk.tools.add(tool);
    throw new Error('setup failed');
  } })).rejects.toThrow('setup failed');
  expect(retry).toThrow(/sealed/);
  options.registry.subscribe({ onChanged() { if (options.registry.list({}).length) throw new Error('admission failed'); } });
  await expect(attachGlue(options)).rejects.toThrow('admission failed');
  expect(history).toEqual(['unbind', 'unbind']);
  expect(options.registry.list({})).toEqual([]);
});

it('restores the previous generation and attempts every cleanup after partial activation', async () => {
  const { options, history } = fixture();
  const prior = await attachGlue(options);
  const snapshot = options.registry.list({})[0];
  await expect(attachGlue({ ...options, callSites: { ...options.callSites, async second({ defer }) {
    defer(() => { history.push('partial'); throw new Error('cleanup'); });
    throw new Error('activation');
  } } })).rejects.toThrow(AggregateError);
  expect(history).toEqual(['partial', 'first', 'unbind']);
  expect(options.registry.list({})[0]).toBe(snapshot);
  await prior.detach();
  expect(options.registry.list({})).toEqual([]);
});

it('does not let a stale detach unregister another generation', async () => {
  const { options } = fixture();
  const prior = await attachGlue(options);
  const next = await attachGlue(options);
  await prior.detach();
  expect(options.registry.list({})).toHaveLength(1);
  await next.detach();
  expect(options.registry.list({})).toHaveLength(0);
});

it('does not revive a generation detached during replacement', async () => {
  const { options } = fixture();
  const prior = await attachGlue(options);
  await expect(attachGlue({ ...options, callSites: { ...options.callSites, async second() {
    await prior.detach();
    throw new Error('replacement failed');
  } } })).rejects.toThrow('replacement failed');
  expect(options.registry.list({})).toEqual([]);
});
