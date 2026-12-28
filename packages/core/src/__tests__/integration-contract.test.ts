import { expandManifest } from '../../../../scripts/lib/exports-map.mjs';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import * as core from '../index.js';
import * as gated from '../gated-mutations.js';
import * as errors from '../model-facing-tool-errors.js';
import * as contributions from '../contribution-registry.js';
import * as entries from '../provider-entry.js';
import * as kit from '../provider-entry/testkit.js';
import * as table from '../contracts/table.js';
import * as naming from '../naming.js';

describe('integrated package entry points', () => {
  it('publishes each extraction with matching universal runtime metadata', async () => {
    const manifest = expandManifest(JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')), new URL('../../package.json', import.meta.url));
    for (const subpath of ['gated-mutations', 'model-facing-tool-errors', 'contribution-registry', 'naming',
      'provider-entry', 'provider-entry/testkit', 'contracts/model', 'contracts/table']) {
      expect(manifest.exports[`./${subpath}`]).toEqual({
        types: `./dist/${subpath}.d.ts`, import: `./dist/${subpath}.js`, default: `./dist/${subpath}.js`,
      });
      expect(manifest.jini.entries[`./${subpath}`]).toBe('universal');
    }
    expect(manifest.jini.entries['.']).toBe('universal');
    expect(manifest.jini.entries['./composition']).toBe('universal');
  });

  it('shares class and factory identities between the root and subpaths', () => {
    expect(core.ForbiddenError).toBe(gated.ForbiddenError);
    expect(core.TokenExpiredError).toBe(gated.TokenExpiredError);
    expect(core.reclassifyToolError).toBe(errors.reclassifyToolError);
    expect(core.createContributionRegistry).toBe(contributions.createContributionRegistry);
    expect(core.defineProviderEntry).toBe(entries.defineProviderEntry);
    expect(core.ProviderRejection).toBe(entries.ProviderRejection);
    expect(core.runProviderEntryConformance).toBe(kit.runProviderEntryConformance);
    expect(core.assertSharedRender).toBe(kit.assertSharedRender);
    expect(core.resourcePort).toBe(entries.resourcePort);
    expect(core.providerEntryValidator).toBe(entries.providerEntryValidator);
    expect(core.toTableData).toBe(table.toTableData);
    expect(core.deriveDuplicateName).toBe(naming.deriveDuplicateName);
    expect(core).not.toHaveProperty('authorizeToolInvocation');
    const denied = new gated.ForbiddenError({ message: 'denied', reasonCode: 'DENIED' });
    expect(core.reclassifyToolError({ err: denied, rules: [core.forbiddenRule({
      domainPrefix: 'EXAMPLE', error: core.ForbiddenError,
    })] })).toBeInstanceOf(core.ToolInputError);
  });
});

describe('remaining object argument contracts', () => {
  it('preserves error messages, causes and marker identities', () => {
    const cause = new Error('upstream');
    for (const ErrorClass of [
      gated.TokenExpiredError, gated.TokenAlreadyRedeemedError, gated.PlanStaleError,
      gated.UnauthenticatedError, gated.WorkspaceMismatchError,
    ]) {
      const error = new ErrorClass({ message: 'failure' }, { cause });
      expect(error).toBeInstanceOf(ErrorClass);
      expect(error.message).toBe('failure');
      expect(error.cause).toBe(cause);
    }
    const error = new gated.ForbiddenError({ message: 'denied', reasonCode: 'DENIED' }, { cause });
    expect(error.reasonCode).toBe('DENIED');
    expect(error.cause).toBe(cause);
  });

  it('enumerates and clears only the selected contribution instance', () => {
    const keyOf = ({ contribution }: { contribution: { id: string } }) => contribution.id;
    const first = contributions.createContributionRegistry({ keyOf });
    const second = contributions.createContributionRegistry({ keyOf });
    first.register({ contribution: { id: 'one' } });
    second.register({ contribution: { id: 'two' } });
    first.clear({});
    expect(first.list({})).toEqual([]);
    expect(second.list({})).toEqual([{ id: 'two' }]);
  });

  it('uses zero-argument clock/ID getters and object arguments for approval operations', async () => {
    const nowMs = vi.fn(() => Date.parse('2026-10-01T00:00:00.000Z'));
    const newId = vi.fn(() => 'plan-id');
    const generateToken = vi.fn((_required: Record<string, never>) => 'opaque-token');
    const computePlan = vi.fn(async (_required: Record<string, never>) => ({ planHash: 'hash', details: { approved: true } }));
    const executeMutation = vi.fn(async (verified: { planHash: string; details: unknown }) => verified);
    const hooks: gated.GatedMutationHooks<unknown, unknown> = {
      domain: 'example', readPermission: 'read', mutatePermission: 'write', scopeId: 'scope',
      computePlan, executeMutation, resolveActorClassIdentity: async ({ principalId }) => principalId,
    };
    const tokens = new gated.InMemoryTokenStore({});
    const deps: gated.GatewayDeps = {
      clock: { nowMs }, idGen: { newId }, generateToken, ttlSeconds: 600, tokens,
      authorize: async () => ({ allowed: true, reason: 'granted' }),
    };
    const required = { deps, hooks, principalId: 'user', principalKind: 'user' as const };
    const preview = await gated.plan(required);
    expect(await tokens.count({})).toBe(0);
    const token = await gated.confirm({ ...required, planId: preview.planId, planHash: preview.planHash });
    expect(await gated.execute({ ...required, confirmationToken: token.confirmationToken })).toEqual({
      planHash: 'hash', details: { approved: true },
    });
    for (const callback of [generateToken, computePlan]) {
      expect(callback).toHaveBeenCalledWith({});
      expect(callback.mock.calls.every(args => args.length === 1)).toBe(true);
    }
    expect(token.createdAt).toBe('2026-10-01T00:00:00.000Z');
    for (const getter of [nowMs, newId]) {
      expect(getter).toHaveBeenCalledWith();
      expect(getter.mock.calls.every(args => args.length === 0)).toBe(true);
    }
    expect(executeMutation).toHaveBeenCalledTimes(1);
    await expect(gated.execute({ ...required, confirmationToken: token.confirmationToken }))
      .rejects.toBeInstanceOf(gated.TokenAlreadyRedeemedError);
    expect(executeMutation).toHaveBeenCalledTimes(1);
  });

  it('gives an exhaustion port the actual bounded search context', async () => {
    const error = new Error('exhausted');
    const onExhausted = vi.fn((_required: { base: string; maxAttempts: number }): never => { throw error; });
    await expect(naming.deriveAvailableName({
      base: 'name', isTaken: async () => true,
      withSuffix: ({ base, suffix }) => `${base} ${suffix}`,
      exhaustionMessage: () => 'fallback',
    }, { maxAttempts: 2, onExhausted })).rejects.toBe(error);
    expect(onExhausted).toHaveBeenCalledWith({ base: 'name', maxAttempts: 2 });
  });
});

it('selects a plugin by legacy id and invokes its port with no vendor dependency in the tool', async () => {
  const registry = core.createProviderRegistry<entries.ProviderEntry<{ read(): Promise<core.ProviderResult<string[]>> }, 'read'>>(
    { contract: 'demo' },
  );
  const provider = entries.defineProviderEntry({
    contract: 'demo', port: { kind: 'operation', methods: ['read'] }, version: 1, credentialKeys: [], capabilities: ['read'],
    supports: request => request === 'read',
    load: async () => ({ read: async () => core.providerOk({ value: ['=value'] }) }),
  });
  expect(registry.contribute({
    contract: 'demo', pluginId: 'sample', definition: { id: 'demo_vendor', provider },
  })).toBe(true);
  const selected = await core.selectProvider(registry, {
    aliases: core.createProviderIdAliases({ 'demo-vendor': 'demo_vendor' }),
    explicitId: 'demo-vendor', request: 'read',
  });
  if (selected.status !== 'ok') throw new Error(selected.error.message);
  expect(selected.value).toMatchObject({ id: 'demo_vendor', origin: 'plugin', pluginId: 'sample' });
  const result = await core.invokeProvider(selected.value, 'read', port => port.read());
  if (result.status !== 'ok') throw new Error(result.error.message);
  expect(core.toTableData(result.value)).toEqual({
    schemaVersion: 1, columns: [{ name: 'value', type: 'string' }], rows: [["'=value"]], truncated: false,
  });
});
