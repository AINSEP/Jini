import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createAgentRuntimeBindings } from '@jini-ai/agent-runtime';
import { createSpawnPort } from '@jini-ai/node-adapters/process';
import { expect, it, vi } from 'vitest';
import { createApprovalCards } from '../approval-cards/index.js';
import { createLocalNodeDaemon } from '../create-local-node-daemon.js';
import { hostEgressPorts } from './fixtures/host-egress-ports.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';
import { readWaivedDeleteCard } from './fixtures/waived-delete-card.js';

const agent = `
const send = frame => console.log(JSON.stringify(frame));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line);
  if (frame.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } });
  } else if (frame.type === 'user') {
    require('node:fs').appendFileSync('turns', process.pid + '\\n');
    send({ ...frame, isReplay: true });
    send({ type: 'assistant', message: { id: frame.uuid, stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
    send({ type: 'result', stop_reason: 'end_turn', usage: { input_tokens: 1 }, total_cost_usd: 0 });
  }
});`;

it('reuses the local preset executor across builtin HTTP chat runs and exits after ordinary jobs', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'live-chat-preset-'));
  const children: ChildProcess[] = [];
  const daemon = await createLocalNodeDaemon({
    ...hostEgressPorts, dataDir, packs: [], open: (file, settings) => new Database(file, settings),
    approvalCards: createApprovalCards({ personForRun: () => ({ id: 'owner' }), resolvePerson: () => undefined }),
    osPorts: { ...nodeOsPorts, spawn: createSpawnPort({ spawn: (_command, _args, options) => {
      const child = spawn(process.execPath, ['-e', agent], options);
      children.push(child);
      return child;
    } }) },
    agentExecutor: {
      readAgentBehavior: readWaivedDeleteCard,
      bindAgentRuntime: ({ runtime, binding = createAgentRuntimeBindings({ runtime }) }) => ({
        ...binding,
        defs: { ...binding.defs, ensureCapabilities: async () => {},
          capabilities: () => ({ sessionName: true, replayUserMessages: true }) },
        launch: { ...binding.launch, resolve: () => ({ selectedPath: '/fake/cli', pathResolvedPath: '/fake/cli', configuredOverridePath: null,
          launchPath: '/fake/cli', launchKind: 'selected', childPathPrepend: [], diagnostic: null }), applyEnv: ({ env }) => env },
        models: { ...binding.models, resolveForLaunch: async () => ({ model: 'fixture-model',
          resolution: { status: 'resolved', id: 'fixture-model', source: 'rpc', resolvedAt: '2026-10-13T00:00:00.000Z', launchFingerprint: 'fixture' },
          catalog: { models: [{ id: 'fixture-model', label: 'fixture-model', identityKind: 'concrete' }], source: 'rpc', freshness: 'fresh',
            fetchedAt: '2026-10-13T00:00:00.000Z', expiresAt: '2026-10-13T01:00:00.000Z', coverage: 'account', launchFingerprint: 'fixture', diagnostics: [] },
        }) },
      }),
    },
    resolveRunInput: ({ contextRef }) => ({ agentId: 'claude', prompt: 'hi', cwd: dataDir,
      ...(contextRef === 'owner' ? { liveChat: { workspaceId: 'test', principalId: 'owner', chatId: 'chat' } } : {}) }),
  });
  async function start(contextRef: string) {
    const response = await fetch(daemon.url + '/api/runs', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contextRef, agentId: 'claude' }),
    });
    expect(response.status).toBe(201);
    const { run } = await response.json() as { run: { id: string } };
    await vi.waitFor(async () => {
      expect(await (await fetch(daemon.url + '/api/runs/' + run.id)).json()).toMatchObject({ run: { state: 'succeeded' } });
    }, { timeout: 5000 });
  }
  try {
    await start('owner');
    await start('owner');
    await start('job');
    expect(children).toHaveLength(2);
    expect(readFileSync(join(dataDir, 'turns'), 'utf8').trim().split('\n').map(Number))
      .toEqual([children[0]!.pid, children[0]!.pid, children[1]!.pid]);
    expect(children[0]!.exitCode).toBeNull();
    await vi.waitFor(() => expect(children[1]!.exitCode).toBe(0));
    const search = await fetch(daemon.url + '/api/tools/search?q=' + encodeURIComponent('my MCP'));
    expect(search.status).toBe(200);
    const { hits } = await search.json() as { hits: { id: string }[] };
    expect(hits.map(({ id }) => id)).toEqual(expect.arrayContaining(['get_personal_cli_tools', 'set_personal_cli_tools']));
    const settingsUrl = daemon.url + '/api/settings/personal-cli-tools';
    expect(await (await fetch(settingsUrl)).json()).toEqual({ enabled: true });
    const changed = await fetch(settingsUrl, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }),
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ enabled: false });
    await vi.waitFor(() => expect(children[0]!.exitCode !== null || children[0]!.signalCode !== null).toBe(true));
    await start('owner');
    expect(children).toHaveLength(3);
    expect(readFileSync(join(dataDir, 'turns'), 'utf8').trim().split('\n').map(Number).at(-1)).toBe(children[2]!.pid);
    const readback = new Database(join(dataDir, 'events.db'), { readonly: true });
    try {
      expect(readback.prepare('SELECT value_json FROM jini_daemon_settings WHERE key = ?').get('cliIsolation')).toEqual({ value_json: 'false' });
    } finally {
      readback.close();
    }
  } finally {
    await daemon.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
  await vi.waitFor(() => expect(children[0]!.exitCode !== null || children[0]!.signalCode !== null).toBe(true));
});
