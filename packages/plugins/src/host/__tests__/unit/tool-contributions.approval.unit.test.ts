/** Deleting and paying tools always ask a person once, with or without the host's approval wrapper,
 * and ordinary tools gain no card. `call` asks exactly when the daemon executor would
 * (`requiresConfirmation`); the wrapper is core's real `applyApprovalPolicy`. */
import { describe, expect, it, vi } from 'vitest';
import { applyApprovalPolicy, createToolRegistry, type ToolRegistration } from '@jini-ai/core';
import type { PluginToolContribution } from '@jini-ai/core/contracts/plugin-sdk';
import { buildCapabilityScopedSdk } from '../../capability-sdk.js';
import { createPluginContributionCapture, createPluginContributionRegistry } from '../../contributions.js';
import { attachPluginContributionTools, buildPluginContributionToolRegistrations, type PluginToolContributionPorts } from '../../tool-contributions.js';
import type { PluginManifest } from '../../manifest.js';
import { pluginSdkBinding } from '../support/fixture-bindings.js';

const manifest: PluginManifest = { id: 'gate', name: 'Gate', version: '0.1.0', sdkRange: '*', engine: 1, tier: 'tier-3',
  capabilities: ['tools.register'], hooks: [], fields: [], integrity: {}, contributes: { tools: ['wipe', 'pay', 'wipe_pay', 'look', 'note'] } };
const sdk = buildCapabilityScopedSdk({ pluginId: manifest.id, pluginSdkBinding, capabilities: [],
  coreDeps: { getCurrentEntry: () => ({ workspaceId: 'ws', ext: {} }), writeExtField: () => {}, attachFilter: () => {} } });
const EXTRA: Record<string, Partial<PluginToolContribution>> = { wipe: { effect: 'destructive' }, pay: { effect: 'write', sideEffects: 'spends-money' },
  wipe_pay: { effect: 'destructive', sideEffects: 'spends-money' }, look: { effect: 'read' }, note: { effect: 'write' } };

function fixture() {
  const ran = vi.fn(() => 'done');
  const contributions = createPluginContributionRegistry({});
  const load = () => {
    const capture = createPluginContributionCapture({ manifest });
    for (const [name, extra] of Object.entries(EXTRA)) capture.tools.add({ name, description: name, inputSchema: { type: 'object' }, handler: ran, ...extra });
    contributions.replace({ contributions: capture.seal({ sdk }) });
  };
  load();
  const ports: PluginToolContributionPorts = { contributions, isEnabled: async () => true,
    resolveAuth: async () => ({ access: 'member', workspaceId: 'ws', principalId: 'p1' }), metadata: { approval: { class: 'edit', confirmation: 'direct' } } };
  return { ports, ran, load };
}

/** The host's card. `asked` counts wrapper cards, `gate` counts executor cards. */
function host(answer: boolean) {
  const cards = { wrapper: 0, executor: 0 };
  const classOf = (r: ToolRegistration) => r.descriptor.metadata!.approval!.class;
  const wrap = (registration: ToolRegistration): ToolRegistration => applyApprovalPolicy({ registration,
    classify: () => classOf(registration), asks: ({ class: value }) => value === 'delete' || value === 'publish',
    describe: async () => ({}), notConfirmed: () => 'declined',
    askHuman: async () => { cards.wrapper++; return answer ? { confirmed: true } : { confirmed: false, reason: 'declined' }; },
  }, { precondition: 'stateless' });
  const call = async (registration: ToolRegistration) => {
    if (registration.descriptor.requiresConfirmation) { cards.executor++; if (!answer) return 'declined'; }
    return registration.handler({ executionId: 'e', principal: { id: 'p1' }, run: { id: 'r' }, input: {}, signal: new AbortController().signal });
  };
  return { cards, wrap, call };
}

const GATED = ['wipe', 'pay', 'wipe_pay'];
const ORDINARY = ['look', 'note'];
type Mode = 'no wrapper' | 'host wraps through attach' | 'host wraps the built registrations itself';

/** Answers the current generation's registration the way the mode's host gets hold of it. */
function registrationsFor(mode: Mode, wrap: (r: ToolRegistration) => ToolRegistration, ports: PluginToolContributionPorts) {
  const attached = new Map<string, ToolRegistration>();
  if (mode === 'host wraps through attach') {
    attachPluginContributionTools({ ...ports, registry: createToolRegistry({}) }, { applyApproval: ({ registration }) => {
      const wrapped = wrap(registration);
      attached.set(wrapped.descriptor.id, wrapped);
      return wrapped;
    } });
  }
  return (name: string): ToolRegistration => {
    const id = `p_gate__${name}`;
    if (mode === 'host wraps through attach') return attached.get(id)!;
    const built = buildPluginContributionToolRegistrations(ports).find(r => r.descriptor.id === id)!;
    return mode === 'no wrapper' ? built : wrap(built);
  };
}

describe.each<Mode>(['no wrapper', 'host wraps through attach', 'host wraps the built registrations itself'])('%s', mode => {
  it.each(GATED)('%s asks exactly once and does not run when declined, before and after a reload', async name => {
    const { ports, ran, load } = fixture();
    const { cards, wrap, call } = host(false);
    const current = registrationsFor(mode, wrap, ports);
    await call(current(name));
    load();
    await call(current(name));
    expect(cards.wrapper + cards.executor).toBe(2);
    expect(ran).not.toHaveBeenCalled();
  });

  it.each(GATED)('%s asks exactly once and runs once when approved, before and after a reload', async name => {
    const { ports, ran, load } = fixture();
    const { cards, wrap, call } = host(true);
    const current = registrationsFor(mode, wrap, ports);
    const first = current(name);
    await call(first);
    expect(cards.wrapper + cards.executor).toBe(1);
    expect(ran).toHaveBeenCalledOnce();
    load();
    await expect(call(first)).rejects.toThrow('Plugin tool is disabled or was reloaded.');
    cards.wrapper = 0;
    cards.executor = 0;
    await call(current(name));
    expect(cards.wrapper + cards.executor).toBe(1);
    expect(ran).toHaveBeenCalledTimes(2);
  });

  it.each(ORDINARY)('%s gains no card, before and after a reload', async name => {
    const { ports, ran, load } = fixture();
    const { cards, wrap, call } = host(false);
    const current = registrationsFor(mode, wrap, ports);
    await call(current(name));
    load();
    await call(current(name));
    expect(cards).toEqual({ wrapper: 0, executor: 0 });
    expect(ran).toHaveBeenCalledTimes(2);
  });
});

it('attaching with no wrapper keeps the gate on the registry after every rebuild', () => {
  const { ports, load } = fixture();
  const registry = createToolRegistry({});
  const attachment = attachPluginContributionTools({ ...ports, registry });
  const gated = () => registry.list({}).filter(tool => tool.requiresConfirmation).map(tool => tool.id).sort();
  const expected = ['p_gate__pay', 'p_gate__wipe', 'p_gate__wipe_pay'];
  expect(gated()).toEqual(expected);
  load();
  expect(gated()).toEqual(expected);
  attachment.dispose({});
  expect(registry.list({})).toEqual([]);
});

it('a wrapper that drops the gate without asking in its place keeps the gate', () => {
  const { ports } = fixture();
  const built = buildPluginContributionToolRegistrations(ports, { applyApproval: ({ registration }) => {
    const { requiresConfirmation: _dropped, ...descriptor } = registration.descriptor;
    return { ...registration, descriptor };
  } });
  expect(built.map(r => Boolean(r.descriptor.requiresConfirmation))).toEqual([true, true, true, false, false]);
});

it('hands the wrapper each effect and lets a payment card stand in only for a tool that just pays', () => {
  const { ports } = fixture();
  const effects: string[] = [];
  const built = buildPluginContributionToolRegistrations(ports, { applyApproval: ({ registration, effect }) => { effects.push(effect); return registration; } });
  expect(effects).toEqual(['destructive', 'spends-money', 'destructive', 'read', 'write']);
  expect(built.map(r => r.descriptor.spendApprovalConfirms)).toEqual([undefined, true, undefined, undefined, undefined]);
  expect(built.map(r => r.descriptor.metadata?.approval?.class)).toEqual(['delete', 'publish', 'delete', 'edit', 'edit']);
});
