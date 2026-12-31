import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createAgentRuntimeBindings } from '@jini-ai/agent-runtime';
import { DEFAULT_APPROVAL_CARDS, type ApprovalCardsSettings } from '@jini-ai/core/settings';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { createSurfaceExchangeStore, DEFAULT_SURFACE_IDLE_TTL_MS } from '@jini-ai/daemon/surface-exchanges';
import { createSpawnPort } from '@jini-ai/node-adapters/process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_CARD_ANSWER_PATH, createApprovalCards } from '../approval-cards/index.js';
import { createLocalNodeDaemon, type CreateLocalNodeDaemonConfig, type LocalNodeDaemon } from '../create-local-node-daemon.js';
import { hostEgressPorts } from './fixtures/host-egress-ports.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** The test host's session: a header only its signed-in browser would hold. */
const cards = (settings: () => ApprovalCardsSettings = () => DEFAULT_APPROVAL_CARDS, options: Parameters<typeof createApprovalCards>[1] = {}) => createApprovalCards({
  personForRun: () => ({ id: 'owner' }),
  resolvePerson: ({ headers }) => {
    const id = headers.get('x-test-session');
    return id ? { id } : undefined;
  },
}, { ...options, readApprovalCards: settings });

async function boot(config: Partial<CreateLocalNodeDaemonConfig<[], never>>): Promise<{ daemon: LocalNodeDaemon; dataDir: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), 'approval-cards-'));
  const daemon = await createLocalNodeDaemon({
    ...hostEgressPorts, osPorts: nodeOsPorts, dataDir, packs: [], open: (file, settings) => new Database(file, settings),
    ...(config as object),
  });
  cleanups.push(async () => { await daemon.stop(); rmSync(dataDir, { recursive: true, force: true }); });
  return { daemon, dataDir };
}

async function startRun(daemon: LocalNodeDaemon): Promise<string> {
  const response = await fetch(`${daemon.url}/api/runs`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contextRef: 'cards', agentId: 'claude' }),
  });
  expect(response.status).toBe(201);
  return (await response.json() as { run: { id: string } }).run.id;
}

interface Card { toolName: string; exchangeId: string; html: string }

/** Reads the run's own event stream, as a chat does, until its `count`th card. */
async function nextCard(daemon: LocalNodeDaemon, runId: string, count = 1): Promise<Card> {
  const abort = new AbortController();
  const response = await fetch(`${daemon.url}/api/runs/${runId}/events`, { signal: abort.signal });
  const reader = response.body!.getReader();
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`run ended with no card: ${text}`);
      text += new TextDecoder().decode(value);
      // Complete lines only: a chunk can end mid-line, after the card's URI and before its tool name.
      const resources = text.split('\n').slice(0, -1).filter(line => line.startsWith('data:') && line.includes('ui://jini/approval/'));
      if (resources.length < count) continue;
      const line = resources[count - 1]!;
      const exchangeId = /ui:\/\/jini\/approval\/([0-9a-f-]+)/.exec(line)![1]!;
      const toolName = /native__delete|mcp__[a-z]+__[a-z_]+/.exec(line)![0];
      return { toolName, exchangeId, html: line };
    }
  } finally {
    abort.abort();
  }
}

function answer(daemon: LocalNodeDaemon, card: Card, { session, decision = 'confirm' }: { session?: string; decision?: string } = {}) {
  return fetch(`${daemon.url}${APPROVAL_CARD_ANSWER_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(session ? { 'x-test-session': session } : {}) },
    body: JSON.stringify({ toolName: card.toolName, params: { __exchangeId: card.exchangeId, decision } }),
  });
}

async function openRun(settings?: () => ApprovalCardsSettings, options?: Parameters<typeof createApprovalCards>[1]) {
  const { daemon } = await boot({ approvalCards: cards(settings, options), onRunStarted: () => {} });
  const runId = await startRun(daemon);
  const ports = daemon.approvalPorts!;
  const context = { conversationId: 'chat', principalId: 'someone', turnId: runId, signal: new AbortController().signal };
  const call = (toolName: string) => ports.personalToolApproval!.approve({ callId: toolName, serverName: 'mail', toolName, input: {} }, context);
  const remove = () => ports.nativeDeleteApproval!.requestApproval(
    { mode: 'raw-command', command: 'rm notes.txt', cwd: '/work', reason: 'unlisted', calls: [] } as never,
    { turnId: runId, signal: context.signal, workspaceRoot: '/work' });
  return { daemon, runId, call, remove };
}

describe('preset approval cards', () => {
  it('opens and answers through the store supplied at boot', async () => {
    const surfaceExchanges = createSurfaceExchangeStore({
      clock: { nowMs: Date.now }, scheduler: createTimeoutScheduler({}),
      idGenerator: { newId: () => 'abc-123' }, defaultChannel: 'mcp-ui',
    });
    const deliver = vi.spyOn(surfaceExchanges, 'deliver');
    const { daemon, runId, remove } = await openRun(undefined, { surfaceExchanges });
    const decision = remove();
    const card = await nextCard(daemon, runId);
    expect(card.exchangeId).toBe('abc-123');
    expect((await answer(daemon, card, { session: 'owner' })).status).toBe(202);
    await expect(decision).resolves.toEqual({ approved: true });
    expect(deliver).toHaveBeenCalledOnce();
  });

  it('holds a delete until the signed-in person it was raised for answers', async () => {
    const { daemon, runId, remove } = await openRun();
    const decision = remove();
    const card = await nextCard(daemon, runId);
    expect(card.html).toContain('rm notes.txt');
    // What will be deleted is on the card itself, not folded away.
    expect(card.html).not.toContain('mcpui-detail-disclosure mcpui-detail-code');
    expect((await answer(daemon, card)).status).toBe(401);
    expect((await answer(daemon, card, { session: 'intruder' })).status).toBe(409);
    expect((await answer(daemon, card, { session: 'owner' })).status).toBe(202);
    await expect(decision).resolves.toEqual({ approved: true });
    expect((await answer(daemon, card, { session: 'owner' })).status).toBe(409);
  });

  it('refuses a delete the person cancels', async () => {
    const { daemon, runId, remove } = await openRun();
    const decision = remove();
    expect((await answer(daemon, await nextCard(daemon, runId), { session: 'owner', decision: 'cancel' })).status).toBe(202);
    await expect(decision).resolves.toMatchObject({ approved: false });
  });

  it.each(['delete_message', 'pay_invoice', 'send_money', 'remove_role', 'send_email', 'send_message', 'post_social_message', 'grant_access'])('shows a card for %s', async toolName => {
    const { daemon, runId, call } = await openRun();
    const decision = call(toolName);
    const card = await nextCard(daemon, runId);
    expect(card.toolName).toBe(`mcp__mail__${toolName}`);
    await answer(daemon, card, { session: 'owner' });
    await expect(decision).resolves.toEqual({ approved: true });
  });

  it.each(['update_record', 'read_inbox', 'get_price_quote', 'hide_comment', 'label_message', 'publish_post'])('adds no card for %s', async toolName => {
    const { call } = await openRun();
    await expect(call(toolName)).resolves.toEqual({ approved: true });
  });

  it('follows the Approval cards setting for deletes and payments', async () => {
    const { call, remove } = await openRun(() => ({ ...DEFAULT_APPROVAL_CARDS, deletion: false, spending: false }));
    await expect(remove()).resolves.toEqual({ approved: true });
    await expect(call('delete_message')).resolves.toEqual({ approved: true });
    await expect(call('pay_invoice')).resolves.toEqual({ approved: true });
  });

  it('follows outbound and access settings while keeping deletion cards for access removal', async () => {
    const { daemon, runId, call } = await openRun(() => ({ ...DEFAULT_APPROVAL_CARDS, outbound: false, access: false }));
    await expect(call('send_message')).resolves.toEqual({ approved: true });
    await expect(call('grant_access')).resolves.toEqual({ approved: true });
    const deletion = call('remove_role');
    const card = await nextCard(daemon, runId);
    expect(card.toolName).toBe('mcp__mail__remove_role');
    expect((await answer(daemon, card, { session: 'owner', decision: 'cancel' })).status).toBe(202);
    await expect(deletion).resolves.toMatchObject({ approved: false });
  });

  it('applies the default settings when the host reads none', async () => {
    const { daemon } = await boot({ onRunStarted: () => {}, approvalCards: createApprovalCards({
      personForRun: () => ({ id: 'owner' }), resolvePerson: () => ({ id: 'owner' }) }) });
    const runId = await startRun(daemon);
    const decision = daemon.approvalPorts!.personalToolApproval!.approve({ callId: '1', serverName: 'mail', toolName: 'delete_message', input: {} },
      { conversationId: 'chat', principalId: 'owner', turnId: runId, signal: new AbortController().signal });
    await answer(daemon, await nextCard(daemon, runId), { decision: 'cancel' });
    await expect(decision).resolves.toMatchObject({ approved: false });
  });

  it('refuses when the turn has ended or ends while the card is open', async () => {
    const { daemon, runId } = await openRun();
    const remove = (signal: AbortSignal) => daemon.approvalPorts!.nativeDeleteApproval!.requestApproval(
      { mode: 'raw-command', command: 'rm notes.txt', cwd: '/work', reason: 'unlisted', calls: [] } as never,
      { turnId: runId, signal, workspaceRoot: '/work' });
    await expect(remove(AbortSignal.abort())).resolves.toMatchObject({ approved: false });
    const turn = new AbortController();
    const decision = remove(turn.signal);
    const card = await nextCard(daemon, runId);
    turn.abort();
    await expect(decision).resolves.toMatchObject({ approved: false });
    expect((await answer(daemon, card, { session: 'owner' })).status).toBe(409);
  });

  it('refuses a card nobody answers in time', async () => {
    const { remove } = await openRun();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const decision = remove();
      await vi.advanceTimersByTimeAsync(DEFAULT_SURFACE_IDLE_TTL_MS);
      await expect(decision).resolves.toMatchObject({ approved: false, expired: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a body that is not JSON', async () => {
    const { daemon } = await openRun();
    const post = (body: string) => fetch(`${daemon.url}${APPROVAL_CARD_ANSWER_PATH}`,
      { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session': 'owner' }, body });
    expect((await post('{')).status).toBe(400);
    expect((await post('[1]')).status).toBe(400);
  });

  it('answers nothing but a waiting card', async () => {
    const { daemon } = await openRun();
    const post = (body: unknown) => fetch(`${daemon.url}${APPROVAL_CARD_ANSWER_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-session': 'owner' }, body: JSON.stringify(body),
    });
    expect((await post({ toolName: 'native__delete', params: {} })).status).toBe(400);
    expect((await post({ toolName: 'daemon.db.reset', params: { __exchangeId: 'x', decision: 'confirm' } })).status).toBe(403);
    expect((await post({ toolName: 'native__delete', params: { __exchangeId: 'x', decision: 'confirm' } })).status).toBe(409);
  });
});

/** A CLI that asks before `rm`, records the answer, and ends its turn. */
const agent = `
const fs = require('node:fs');
const send = frame => console.log(JSON.stringify(frame));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line);
  if (frame.type === 'control_request') {
    if (frame.request.hooks) fs.writeFileSync('hooks.json', JSON.stringify(frame.request.hooks));
    send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: { mcpServers: [] } } });
  } else if (frame.type === 'user') {
    send({ ...frame, isReplay: true });
    const hooks = JSON.parse(fs.readFileSync('hooks.json', 'utf8'));
    send({ type: 'control_request', request_id: 'hook-1', request: { subtype: 'hook_callback', callback_id: hooks.PreToolUse[0].hookCallbackIds[0],
      tool_use_id: 'use-1', input: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm notes.txt' }, cwd: process.cwd() } } });
  } else if (frame.type === 'control_response' && frame.response.request_id === 'hook-1') {
    fs.writeFileSync('decision.json', JSON.stringify(frame.response.response));
    send({ type: 'assistant', message: { id: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
    send({ type: 'result', stop_reason: 'end_turn', usage: { input_tokens: 1 }, total_cost_usd: 0 });
  }
});`;

/** The preset's own executor over a fake Claude CLI. */
async function bootWithAgent(approvalCards?: ReturnType<typeof cards>) {
  let cwd = '';
  const spawned = vi.fn();
  const { daemon, dataDir } = await boot({
    ...(approvalCards ? { approvalCards } : {}),
    osPorts: { ...nodeOsPorts, spawn: createSpawnPort({ spawn: (_command, _args, options) => {
      spawned();
      return spawn(process.execPath, ['-e', agent], options);
    } }) },
    agentExecutor: {
      bindAgentRuntime: ({ runtime, binding = createAgentRuntimeBindings({ runtime }) }) => ({
        ...binding,
        defs: { ...binding.defs, ensureCapabilities: async () => {}, capabilities: () => ({ sessionName: true, replayUserMessages: true }) },
        launch: { ...binding.launch, resolve: () => ({ selectedPath: '/fake/cli', pathResolvedPath: '/fake/cli', configuredOverridePath: null,
          launchPath: '/fake/cli', launchKind: 'selected', childPathPrepend: [], diagnostic: null }), applyEnv: ({ env }) => env },
        models: { ...binding.models, resolveForLaunch: async () => ({ model: 'fixture-model',
          resolution: { status: 'resolved', id: 'fixture-model', source: 'rpc', resolvedAt: '2026-10-13T00:00:00.000Z', launchFingerprint: 'fixture' },
          catalog: { models: [{ id: 'fixture-model', label: 'fixture-model', identityKind: 'concrete' }], source: 'rpc', freshness: 'fresh',
            fetchedAt: '2026-10-13T00:00:00.000Z', expiresAt: '2026-10-13T01:00:00.000Z', coverage: 'account', launchFingerprint: 'fixture', diagnostics: [] },
        }) },
      }),
    },
    resolveRunInput: () => ({ agentId: 'claude', prompt: 'delete my notes', cwd }),
  });
  cwd = dataDir;
  writeFileSync(join(cwd, 'notes.txt'), 'keep me');
  return { daemon, cwd, spawned };
}

describe('preset runs', () => {
  it('does not start the agent when the host can show no card', async () => {
    const { daemon, spawned } = await bootWithAgent();
    const response = await fetch(`${daemon.url}/api/runs`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contextRef: 'cards', agentId: 'claude' }),
    });
    expect(response.status).toBe(500);
    const { runs: [run] } = await (await fetch(`${daemon.url}/api/runs`)).json() as { runs: { id: string; state: string }[] };
    expect(run!.state).toBe('failed');
    expect(await (await fetch(`${daemon.url}/api/runs/${run!.id}/events`)).text()).toContain('DELETE_APPROVAL_UNAVAILABLE');
    expect(spawned).not.toHaveBeenCalled();
  });

  it.each([['confirm', {}], ['cancel', { hookSpecificOutput: { permissionDecision: 'deny' } }]])(
    'shows the card before an agent deletes, and passes on %s', async (decision, expected) => {
      const { daemon, cwd } = await bootWithAgent(cards());
      const runId = await startRun(daemon);
      const card = await nextCard(daemon, runId);
      expect(card.toolName).toBe('native__delete');
      expect(existsSync(join(cwd, 'decision.json'))).toBe(false);
      expect((await answer(daemon, card, { session: 'owner', decision })).status).toBe(202);
      await vi.waitFor(() => expect(JSON.parse(readFileSync(join(cwd, 'decision.json'), 'utf8'))).toMatchObject(expected), { timeout: 5000 });
    });
});

it('binds one answer to the original targets and never reuses it for a late call', async () => {
  const { daemon, runId } = await openRun();
  const signal = new AbortController().signal;
  const remove = (index: number) => ({ mode: 'targets' as const, targets: [{
    requestedPath: `notes-${index}.txt`, realPath: `notes-${index}.txt`, kind: 'file' as const, exists: true,
    source: { kind: 'native' as const, tool: 'delete_file' },
  }] });
  const proposals = Array.from({ length: 12 }, (_, index) => remove(index));
  const ask = (proposal: ReturnType<typeof remove>) => daemon.approvalPorts!.nativeDeleteApproval!.requestApproval(
    proposal, { turnId: runId, signal, workspaceRoot: 'workspace' });
  const waiting = proposals.map(ask);
  const card = await nextCard(daemon, runId);
  for (const proposal of proposals) expect(card.html).toContain(proposal.targets[0]!.realPath);
  proposals[0]!.targets[0]!.realPath = 'changed.txt';
  const late = ask(remove(12));
  await answer(daemon, card, { session: 'owner' });
  expect((await Promise.all(waiting)).map(result => result.approved)).toEqual([false, ...Array(11).fill(true)]);
  const next = await nextCard(daemon, runId, 2);
  expect(next.html).toContain('notes-12.txt');
  await answer(daemon, next, { session: 'owner', decision: 'cancel' });
  expect((await late).approved).toBe(false);
});

it('separates payees and action kinds while batching invoices for one payee', async () => {
  const { daemon, runId } = await openRun();
  const context = { conversationId: 'chat', principalId: 'owner', turnId: runId, signal: new AbortController().signal };
  const ask = (toolName: string, payee: string, amount: number) => daemon.approvalPorts!.personalToolApproval!.approve(
    { callId: String(amount), serverName: 'billing', toolName, input: { payee, amount } }, context);
  const decisions = [ask('pay_invoice', 'invoice-payee-alpha', 21), ask('pay_invoice', 'invoice-payee-alpha', 22),
    ask('pay_invoice', 'invoice-payee-beta', 23), ask('refund_payment', 'invoice-payee-alpha', 24)];
  const cards = await Promise.all([1, 2, 3].map(count => nextCard(daemon, runId, count)));
  expect(cards[0]!.html).toContain('invoice-payee-alpha');
  expect(cards[0]!.html).not.toContain('invoice-payee-beta');
  expect(cards[1]!.html).toContain('invoice-payee-beta');
  expect(cards[2]!.toolName).toContain('refund');
  for (const card of cards) await answer(daemon, card, { session: 'owner', decision: card === cards[0] ? 'confirm' : 'cancel' });
  expect((await Promise.all(decisions)).map(result => result.approved)).toEqual([true, true, false, false]);
});
