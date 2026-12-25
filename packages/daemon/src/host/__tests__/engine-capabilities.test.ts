import { expect, it } from 'vitest';
import { describeEngineCapabilities } from '../engine-capabilities.js';
import { boot, finish, fixture, stubExecutor } from './fixture.js';

const agy = { id: 'antigravity', externalMcpInjection: 'env-passthrough' as const };
const toolIds = { attachments: ['files.read'], dataCards: ['ui.render'], externalWebTools: ['weather.get', 'web.search'] };

it('reports declared image delivery and keeps unaudited image support unknown', () => {
  for (const images of ['native', 'prompt-path', 'unsupported'] as const) {
    expect(describeEngineCapabilities({ def: { ...agy, imageDelivery: images } }).attachments.images).toBe(images);
  }
  expect(describeEngineCapabilities({ def: agy }).attachments.images).toBe('unknown');
});

it('reports agy setup and scoped MCP support without guessing which host tools exist', () => {
  expect(describeEngineCapabilities({ def: agy })).toEqual({
    engineId: 'antigravity', hostTools: { delivery: 'env-passthrough', requiresPersonalSetup: true },
    attachments: { images: 'unknown', files: { state: 'unknown', toolIds: [] } },
    dataCards: { state: 'unknown', toolIds: [] }, externalWebTools: { state: 'unknown', toolIds: [] },
  });
});

it('keeps the setup requirement for a per-session server that still needs the CLI settings changed', () => {
  const session = { id: 'antigravity', externalMcpInjection: 'acp-merge' as const };
  expect(describeEngineCapabilities({ def: { ...session, mcpPersonalSettings: true } }).hostTools).toEqual({ delivery: 'acp-merge', requiresPersonalSetup: true });
  expect(describeEngineCapabilities({ def: session }).hostTools).toEqual({ delivery: 'acp-merge', requiresPersonalSetup: false });
});

it('intersects host declarations with the authoritative run view and returns detached ids', () => {
  const visibleToolIds = ['files.read', 'ui.render', 'weather.get'];
  const options = { toolIds, visibleToolIds };
  const metadata = describeEngineCapabilities({ def: agy }, options);
  expect(metadata.attachments.files).toEqual({ state: 'available', toolIds: ['files.read'] });
  expect(metadata.dataCards).toEqual({ state: 'available', toolIds: ['ui.render'] });
  expect(metadata.externalWebTools).toEqual({ state: 'available', toolIds: ['weather.get'] });
  visibleToolIds.length = 0;
  expect(metadata.externalWebTools.toolIds).toEqual(['weather.get']);
  expect(describeEngineCapabilities({ def: agy }, options).externalWebTools).toEqual({ state: 'unavailable', toolIds: [] });
});

it('does not advertise host tools for engines with no MCP delivery or missing feature declarations', () => {
  const options = { toolIds, visibleToolIds: ['ui.render', 'weather.get'] };
  const unsupported = describeEngineCapabilities({ def: { id: 'plain' } }, options);
  expect(unsupported.dataCards).toEqual({ state: 'unavailable', toolIds: [] });
  expect(unsupported.externalWebTools).toEqual({ state: 'unavailable', toolIds: [] });
  expect(unsupported.hostTools).toEqual({ delivery: null, requiresPersonalSetup: false });
  expect(describeEngineCapabilities({ def: agy }, { visibleToolIds: ['ui.render'] }).dataCards.state).toBe('unknown');
  expect(describeEngineCapabilities({ def: agy }, { toolIds: { dataCards: [] } }).dataCards.state).toBe('unavailable');
});

it('queries engine metadata before sending and uses each live run catalog without leaking another run', async () => {
  const f = fixture();
  f.required.run.agentRuntime.defs.get = ({ id }) => id === 'missing' ? null : ({
    id, name: id, bin: id, versionArgs: [], fallbackModels: [], streamFormat: 'plain',
    buildArgs: () => [], externalMcpInjection: 'env-passthrough',
  });
  f.required.tools.capabilityToolIds = { dataCards: ['scope_probe'], externalWebTools: ['scope_probe'] };
  f.required.tools.catalogFor = ({ scope, registry }) => f.tools.catalog({ registry: {
    list: () => scope?.name === 'visible' ? registry.list({}) : [],
  } });
  const make = stubExecutor();
  const host = await boot(f.required, { makeAgentExecutor: make });
  const a = await host.startTurn({ agentId: 'antigravity', prompt: 'a' }, { scope: { name: 'visible' } });
  const b = await host.startTurn({ agentId: 'antigravity', prompt: 'b' }, { scope: { name: 'hidden' } });
  try {
    expect(host.capabilities({ agentId: 'antigravity' })?.dataCards.state).toBe('unknown');
    expect(host.capabilities({ agentId: 'missing' })).toBeNull();
    expect(host.capabilities({ agentId: 'antigravity' }, a)?.dataCards).toEqual({ state: 'available', toolIds: ['scope_probe'] });
    expect(host.capabilities({ agentId: 'antigravity' }, b)?.externalWebTools).toEqual({ state: 'unavailable', toolIds: [] });
    expect(host.capabilities({ agentId: 'another' }, a)).toBeNull();
    expect(host.capabilities({ agentId: 'antigravity' }, { runId: 'forged' })).toBeNull();
    await finish(make.mock.calls[0]![0].lifecycle, a.runId);
    expect(host.capabilities({ agentId: 'antigravity' }, a)).toBeNull();
    expect(host.capabilities({ agentId: 'antigravity' }, b)?.externalWebTools.state).toBe('unavailable');
  } finally {
    const lifecycle = make.mock.calls[0]![0].lifecycle;
    await Promise.all([finish(lifecycle, a.runId), finish(lifecycle, b.runId)]);
    await host.close({});
  }
  expect(host.capabilities({ agentId: 'antigravity' }, a)).toBeNull();
  expect(host.capabilities({ agentId: 'antigravity' })).toBeNull();
});
