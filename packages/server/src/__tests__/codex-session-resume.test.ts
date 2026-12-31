import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRuntimeBindings, type NativeAgentRuntime } from '@jini-ai/agent-runtime';
import type { AgentRuntimePort } from '@jini-ai/daemon/ports/agent-runtime';
import { createSpawnPort } from '@jini-ai/node-adapters/process';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import Database from 'better-sqlite3';
import { expect, it, onTestFinished } from 'vitest';
import { createJiniKernelBase } from '../kernel-base.js';
import { nodeOsPorts } from './fixtures/node-os-ports.js';
import { readWaivedDeleteCard } from './fixtures/waived-delete-card.js';

const threadId = '019642f1-c500-7000-8000-000000000001';
const fixtureCli = String.raw`
const { DatabaseSync } = require('node:sqlite');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
process.stdin.resume();
const args = process.argv.slice(1);
if (args[0] === 'app-server') {
  // An older Codex has no app-server: it exits, and the daemon must fall back to exec.
  process.stdin.once('data', () => process.exit(2));
} else {
  const sqlite = JSON.parse(args.find(arg => arg.startsWith('sqlite_home=')).slice('sqlite_home='.length));
  const db = new DatabaseSync(join(sqlite, 'state_5.sqlite'));
  const id = ${JSON.stringify(threadId)};
  if (args[1] === 'resume') {
    // The thread id is a positional; daemon config overrides may follow it.
    const row = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(args.find(arg => /^[0-9a-f-]{36}$/.test(arg)));
    if (readFileSync(row.rollout_path, 'utf8') !== id) throw new Error('Resume lost the rollout');
  } else {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)');
    const path = join(process.env.CODEX_HOME, 'sessions', 'rollout.jsonl');
    writeFileSync(path, id);
    db.prepare('INSERT INTO threads VALUES (?, ?)').run(id, path);
  }
  process.stdout.write(JSON.stringify({type: 'thread.started', thread_id: id}) + '\n');
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'fixture reply' } }) + '\n');
  db.close();
}
`;

function decorateLegacyBinding({ runtime }: { runtime: NativeAgentRuntime }): AgentRuntimePort {
  // This pre-existing decorator form never forwards a second options argument.
  const bound = createAgentRuntimeBindings({ runtime });
  return { ...bound, defs: { ...bound.defs, ensureCapabilities: async () => {} }, launch: {
    ...bound.launch, resolve: () => ({ selectedPath: process.execPath, pathResolvedPath: process.execPath, configuredOverridePath: null,
      launchPath: process.execPath, launchKind: 'selected', childPathPrepend: [], diagnostic: null }), applyEnv: ({ env }) => env,
  }, models: { ...bound.models, resolveForLaunch: async () => ({ model: 'fixture-model',
    resolution: { status: 'resolved', id: 'fixture-model', source: 'rpc', resolvedAt: '2026-10-13T00:00:00.000Z', launchFingerprint: 'fixture' },
    catalog: { models: [{ id: 'fixture-model', label: 'fixture-model', identityKind: 'concrete' }], source: 'rpc', freshness: 'fresh',
      fetchedAt: '2026-10-13T00:00:00.000Z', expiresAt: '2026-10-13T01:00:00.000Z', coverage: 'account', launchFingerprint: 'fixture', diagnostics: [] },
  }) } };
}

it('resumes from the emitted sessionRef after closing the first staged home, even with a legacy decorator', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jini-decorated-codex-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, 'app');
  const native = join(root, 'operator');
  await Promise.all([mkdir(dataDir), mkdir(native)]);
  await writeFile(join(native, 'auth.json'), 'fixture login');
  const homes: string[] = [];
  const fixtureStderr: string[] = [];
  const launches: string[] = [];
  const base = await createJiniKernelBase({ storage: { kind: 'sqlite', dataDir, open: (file, opts) => new Database(file, opts) },
    osPorts: { ...nodeOsPorts, spawn: createSpawnPort({ spawn: (_command, args, options) => {
      homes.push(options.env?.CODEX_HOME ?? '');
      launches.push(args[1] === 'resume' ? 'exec resume' : args[0]!);
      const child = spawn(process.execPath, ['-e', fixtureCli, '--', ...args], options);
      child.stderr?.on('data', data => fixtureStderr.push(data.toString()));
      return child;
    } }) }, agentExecutor: { cliIsolation: 'app', hostEnv: { CODEX_HOME: native }, bindAgentRuntime: decorateLegacyBinding, readAgentBehavior: readWaivedDeleteCard } });
  try {
    const turn = async (resumeSessionId?: string) => {
      const { run } = await base.lifecycle.start({ contextRef: 'codex' });
      const events: RunProtocolEvent[] = [];
      await base.lifecycle.stream({ runId: run.id, onEvent: event => events.push(event) });
      await base.agentExecutor.run({ runId: run.id, agentId: 'codex', prompt: 'turn', cwd: root }, resumeSessionId ? {
        resumeSessionId, liveChat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' },
      } : {});
      await base.lifecycle.waitForTerminal({ runId: run.id });
      return events.find(event => event.kind === 'end')?.payload;
    };
    const created = await turn();
    expect(created, fixtureStderr.join('')).toMatchObject({ status: 'succeeded', sessionRef: threadId });
    await expect(access(join(homes[0]!, 'config.toml'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(homes[0]!, 'sessions', 'rollout.jsonl'), 'utf8')).resolves.toBe(threadId);
    await expect(turn(created?.sessionRef)).resolves.toMatchObject({ status: 'succeeded', sessionRef: threadId });
    expect(launches).toEqual(['exec', 'app-server', 'exec resume']);
    // The fallback reuses the home staged for the refused app-server launch.
    expect(homes[2]).toBe(homes[1]);
    expect(new Set(homes).size).toBe(2);
  } finally { await base.close(); }
});
