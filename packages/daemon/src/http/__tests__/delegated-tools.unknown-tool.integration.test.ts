import { createRouteTestErrors } from './fakes/route-host.js';
import { describe, expect, it } from 'vitest';
import { createToolRegistry, type Principal, type ToolRegistry } from '@jini-ai/core';
import {
  createInMemoryEventLog,
  createRunLifecycle,
  createToolExecutor,
  type RunLifecycle,
  type ToolExecutor,
} from '../../index.js';
import { delegatedToolExecuteRoute, type DelegatedToolsHttpDeps } from '../delegated-tools.js';
import type { ToolFamilyPort } from '../../core/tool-family.js';

const PRINCIPAL: Principal = { id: 'unknown-tool-principal' };

interface Harness {
  readonly deps: DelegatedToolsHttpDeps;
  readonly registry: ToolRegistry;
  readonly lifecycle: RunLifecycle;
  readonly principalCalls: unknown[];
  readonly executorCalls: unknown[];
}

/** Real registry and executor, wrapped so every call that reaches the executor or the principal lookup is recorded. */
function buildHarness(options: { withRegistryDep?: boolean; registry?: ToolRegistry; toolFamilies?: ToolFamilyPort } = {}): Harness {
  const registry = options.registry ?? createToolRegistry({});
  registry.register({ descriptor: { id: 'content_read.menu', readOnly: true }, policy: { authorize: () => 'allow' }, handler: async () => 'menu' });
  registry.register({ descriptor: { id: 'writer' }, policy: { authorize: () => 'allow' }, handler: async () => 'wrote' });
  const inner = createToolExecutor({ registry });
  const executorCalls: unknown[] = [];
  const toolExecutor: ToolExecutor = { ...inner, execute: (request) => { executorCalls.push(request); return inner.execute(request); } };
  const principalCalls: unknown[] = [];
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const deps: DelegatedToolsHttpDeps = { reportInternalError: createRouteTestErrors().reportInternalError,
    lifecycle,
    toolExecutor,
    resolvePrincipal: (call) => { principalCalls.push(call); return PRINCIPAL; },
    ...(options.withRegistryDep === false ? {} : { toolRegistry: registry }),
    ...(options.toolFamilies === undefined ? {} : { toolFamilies: options.toolFamilies }),
  };
  return { deps, registry, lifecycle, principalCalls, executorCalls };
}

async function call(harness: Harness, request: { toolId: string; runId?: string; requireReadOnly?: boolean; familyCursor?: number | undefined; input?: unknown }) {
  const { run } = await harness.lifecycle.start({ contextRef: 'ctx-1' });
  const parsed = delegatedToolExecuteRoute.parse({
    body: { ...request, runId: request.runId ?? run.id, toolUseId: 'tu-1' },
    query: {}, params: {},
  });
  if (!parsed.ok) return parsed;
  return delegatedToolExecuteRoute.handle({ input: parsed.value, deps: harness.deps });
}

describe('delegated tool route: a made-up tool id answers 404 UNKNOWN_TOOL on both gateways', () => {
  const GATEWAYS = [
    { name: 'read-only gateway', requireReadOnly: true },
    { name: 'unconstrained gateway', requireReadOnly: false },
  ] as const;

  it.each(GATEWAYS)('$name: names the closest registered ids', async ({ requireReadOnly }) => {
    const harness = buildHarness();
    const result = await call(harness, { toolId: 'content_read', requireReadOnly });
    expect(result).toEqual({ ok: false, error: {
      code: 'UNKNOWN_TOOL',
      message: 'There is no tool named "content_read". Closest names: content_read.menu. Find tools with search_tools.',
    } });
  });

  it.each(GATEWAYS)('$name: leaves the closest-names part out when nothing is close', async ({ requireReadOnly }) => {
    const harness = buildHarness();
    const result = await call(harness, { toolId: 'zzz', requireReadOnly });
    expect(result).toEqual({ ok: false, error: { code: 'UNKNOWN_TOOL', message: 'There is no tool named "zzz". Find tools with search_tools.' } });
  });

  it.each(GATEWAYS)('$name: resolves no principal and reaches no executor', async ({ requireReadOnly }) => {
    const harness = buildHarness();
    await call(harness, { toolId: 'zzz', requireReadOnly });
    expect(harness.principalCalls).toEqual([]);
    expect(harness.executorCalls).toEqual([]);
  });

  it.each(GATEWAYS)('$name: a tool held only by another registry gets the byte-identical answer a made-up id gets', async ({ requireReadOnly }) => {
    const elsewhere = createToolRegistry({});
    elsewhere.register({ descriptor: { id: 'hidden_tool', readOnly: true }, policy: { authorize: () => 'allow' }, handler: async () => 'secret' });
    const harness = buildHarness();
    const hidden = await call(harness, { toolId: 'hidden_tool', requireReadOnly });
    const madeUp = await call(buildHarness(), { toolId: 'hidden_tool', requireReadOnly });
    expect(elsewhere.has({ toolId: 'hidden_tool' })).toBe(true);
    expect(hidden).toEqual(madeUp);
    expect(hidden).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TOOL' } });
  });

  it('a route mounted without a toolRegistry has no registry to decide with and keeps the executor 400 on the unconstrained gateway', async () => {
    const harness = buildHarness({ withRegistryDep: false });
    const result = await call(harness, { toolId: 'zzz' });
    expect(result).toEqual({ ok: false, error: { code: 'BAD_REQUEST', message: 'ToolExecutor: unknown tool "zzz"' } });
  });

  it('a route mounted without a toolRegistry still refuses the read-only gateway as unverifiable', async () => {
    const harness = buildHarness({ withRegistryDep: false });
    const result = await call(harness, { toolId: 'zzz', requireReadOnly: true });
    expect(result).toMatchObject({ ok: false, error: { code: 'TOOL_OPERATION_DENIED' } });
    expect(harness.principalCalls).toEqual([]);
  });

  it('check_messages is an MCP-local tool: both gateways keep its own sentence, now as UNKNOWN_TOOL', async () => {
    for (const requireReadOnly of [true, false]) {
      const result = await call(buildHarness(), { toolId: 'check_messages', requireReadOnly });
      expect(result).toEqual({ ok: false, error: {
        code: 'UNKNOWN_TOOL',
        message: 'check_messages is an MCP-local tool; call check_messages directly, never as toolId in a delegated gateway',
      } });
    }
  });
});

describe('delegated tool route: a tool family answers as a group on both gateways', () => {
  const SELECTOR = { keys: ['kind'], byValue: { menu: 'content_read.menu', gone: 'content_read.gone' } };
  const toolFamilies: ToolFamilyPort = {
    describeFamily: ({ familyId }) => familyId === 'content_read' ? { members: ['content_read.menu', 'content_read.gone'], selector: SELECTOR } : undefined,
  };

  it.each([{ name: 'read-only gateway', requireReadOnly: true }, { name: 'unconstrained gateway', requireReadOnly: false }])(
    '$name: 404 UNKNOWN_TOOL with the group sentence and only the members this registry holds, and nothing runs',
    async ({ requireReadOnly }) => {
      const harness = buildHarness({ toolFamilies });
      const result = await call(harness, { toolId: 'content_read', requireReadOnly });
      expect(result).toEqual({ ok: false, error: {
        code: 'UNKNOWN_TOOL',
        message: '"content_read" is a group of tools, not one tool. Call one of: content_read.menu.',
        details: { family: { id: 'content_read', members: ['content_read.menu'], selector: { keys: ['kind'], byValue: { menu: 'content_read.menu' } } } },
      } });
      expect(harness.principalCalls).toEqual([]);
      expect(harness.executorCalls).toEqual([]);
    });

  it('returns complete family discovery in bounded pages and recommends a selected member past page one', async () => {
    const members = Array.from({ length: 140 }, (_, index) => `content_read.item_${index}`);
    const byValue = Object.fromEntries(members.map((id, index) => [`item_${index}`, id]));
    const toolFamilies: ToolFamilyPort = {
      describeFamily: () => ({ members: [...members, 'content_read.hidden'], selector: { keys: ['kind'], byValue } }),
    };
    const harness = buildHarness({ toolFamilies });
    for (const id of members) {
      harness.registry.register({ descriptor: { id, readOnly: true }, policy: { authorize: () => 'allow' }, handler: async () => id });
    }
    const seenMembers: string[] = [];
    const seenValues: [string, string][] = [];
    let familyCursor: number | undefined;
    for (let index = 0; index < 3; index += 1) {
      const result = await call(harness, { toolId: 'content_read', familyCursor, input: { kind: 'item_130' }, requireReadOnly: true });
      expect(result).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TOOL', message: expect.stringContaining('content_read.item_130') } });
      expect(JSON.stringify(result).length).toBeLessThan(5_000);
      if (result.ok) throw new Error('expected family discovery');
      const { family } = result.error.details as { family: {
        members: string[]; selector?: { byValue: Record<string, string> }; nextCursor?: number;
      } };
      expect(family.members.length).toBeLessThanOrEqual(64);
      seenMembers.push(...family.members);
      seenValues.push(...Object.entries(family.selector?.byValue ?? {}));
      familyCursor = family.nextCursor;
      expect(familyCursor).toBe(index < 2 ? (index + 1) * 64 : undefined);
    }
    expect(seenMembers).toEqual(members);
    expect(seenValues).toEqual(Object.entries(byValue));
    expect(harness.executorCalls).toEqual([]);
    expect(harness.principalCalls).toEqual([]);
  });

  it('continues selector discovery after the last page of members', async () => {
    const member = 'content_read.menu';
    const aliases = Array.from({ length: 70 }, (_, index) => [`alias_${index}`, member] as const);
    const toolFamilies: ToolFamilyPort = {
      describeFamily: () => ({ members: [member], selector: { keys: ['kind'], byValue: Object.fromEntries(aliases) } }),
    };
    const harness = buildHarness({ toolFamilies });
    const first = await call(harness, { toolId: 'content_read' });
    expect(first).toMatchObject({ ok: false, error: { details: { family: {
      members: [member], nextCursor: 64, selector: { byValue: Object.fromEntries(aliases.slice(0, 64)) },
    } } } });
    const second = await call(harness, { toolId: 'content_read', familyCursor: 64 });
    expect(second).toMatchObject({ ok: false, error: { details: { family: {
      members: [], selector: { byValue: Object.fromEntries(aliases.slice(64)) },
    } } } });
    if (second.ok) throw new Error('expected family discovery');
    expect(second.error.details).not.toHaveProperty('family.nextCursor');
  });

  it.each([
    { familyCursor: -1, message: 'familyCursor must be a positive safe integer' },
    { familyCursor: 64, message: 'familyCursor requires a visible tool group id' },
  ])('refuses a continuation on a registered tool ($familyCursor)', async ({ familyCursor, message }) => {
    const harness = buildHarness({ toolFamilies });
    expect(await call(harness, { toolId: 'content_read.menu', familyCursor })).toMatchObject({
      ok: false, error: { code: 'BAD_REQUEST', message },
    });
    expect(harness.principalCalls).toEqual([]);
    expect(harness.executorCalls).toEqual([]);
  });

  it('a route with no toolFamilies keeps the plain unknown-tool answer', async () => {
    const result = await call(buildHarness(), { toolId: 'content_read' });
    expect(result).toEqual({ ok: false, error: {
      code: 'UNKNOWN_TOOL',
      message: 'There is no tool named "content_read". Closest names: content_read.menu. Find tools with search_tools.',
    } });
  });
});

describe('delegated tool route: gate order around the tool decision', () => {
  it.each([false, true])('an unknown runId answers 404 NOT_FOUND before any tool answer (requireReadOnly=%s)', async (requireReadOnly) => {
    const harness = buildHarness();
    const result = await call(harness, { toolId: 'zzz', runId: 'no-such-run', requireReadOnly });
    expect(result).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'run "no-such-run" was not found' } });
    expect(harness.principalCalls).toEqual([]);
  });

  it('a registered write tool on the read-only gateway keeps today\'s 403 text', async () => {
    const harness = buildHarness();
    const result = await call(harness, { toolId: 'writer', requireReadOnly: true });
    expect(result).toEqual({ ok: false, error: {
      code: 'TOOL_OPERATION_DENIED',
      message: 'tool "writer" is not registered as read-only — this gateway executes only tools whose registration declares readOnly; call it through execute_delegated_tool instead',
    } });
    expect(harness.principalCalls).toEqual([]);
  });

  it('a registered write tool on the unconstrained gateway still reaches the principal lookup and the executor', async () => {
    const harness = buildHarness();
    const result = await call(harness, { toolId: 'writer' });
    expect(result).toMatchObject({ ok: true });
    expect(harness.principalCalls).toHaveLength(1);
    expect(harness.executorCalls).toHaveLength(1);
  });
});
