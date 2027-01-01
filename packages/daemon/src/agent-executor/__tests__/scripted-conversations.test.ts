import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { expect, it, onTestFinished } from 'vitest';
import { liveAgentFixture } from '@jini-ai/agent-runtime/testing';
import type { RunProtocolEvent } from '@jini-ai/protocol';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { openSqliteEventLog } from '../../store/event-log/sql/sqlite.js';
import { createAgentExecutor } from '../index.js';
import { nodeRuntime } from './runtime-fixture.js';

const agents = ['claude', 'codex', 'opencode'] as const;
type Agent = typeof agents[number];

const models = { claude: 'claude-sonnet-4-6', codex: 'gpt-5.4', opencode: 'openai/gpt-5.4' };
type Stage = 'normal' | 'before' | 'tool' | 'after' | 'invalid' | 'half' | 'stop';

// The subprocess runs the real staged plugin and emits the CLI's JSON lines.
function openCodeScript(index: number, stage: Stage) {
  return `#!${process.execPath}
const send = frame => console.log(JSON.stringify(frame));
async function run() {
  const plugin = await import(JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).plugin.at(-1));
  const hooks = await plugin.default({ directory: process.cwd() });
  const stage = ${JSON.stringify(stage)};
  const index = ${index};
  if (stage === 'before') process.exit(1);
  if (stage === 'invalid') return console.log('invalid');
  if (stage === 'half') return process.stdout.write('{"type":"text","part":');
  const part = { tool: 'bash', callID: 'call-' + index, state: { status: 'running' } };
  if (stage === 'tool' || stage === 'stop') {
    send({ type: 'tool_use', part });
    if (stage === 'stop') return setInterval(() => {}, 1000);
    process.exitCode = 1;
    return;
  }
  if (index % 4 === 3) {
    const args = { command: 'rm -- draft-' + (index - 1) };
    try {
      await hooks['tool.execute.before'](part, { args });
      part.state = { status: 'completed', input: args, output: 'Approved' };
    } catch {
      part.state = { status: 'error', input: args };
    }
    send({ type: 'tool_use', part });
  }
  send({ type: 'text', part: { text: 'Section ' + index + ' reviewed.' } });
  if (stage === 'after') process.exitCode = 1;
  else send({ type: 'step_finish', part: { reason: 'stop' } });
}
if (process.argv.includes('--version')) console.log('2.1.0');
else if (process.argv.includes('models')) console.log('openai/gpt-5.4');
else if (process.argv.includes('run')) void run();
`;
}

// End the outside CLI at protocol boundaries while the executor is still reading.
function crashScript(stageFile: string) {
  return `
const stage = fs.readFileSync(${JSON.stringify(stageFile)}, 'utf8');
if (stage !== 'normal') {
  process.stdout.write = line => {
    const frame = JSON.parse(line);
    const started = frame.isReplay || frame.method === 'turn/started';
    const item = frame.message?.content?.[0];
    const tool = item?.type === 'tool_use' || frame.method === 'item/started';
    const answer = (frame.type === 'assistant' && item?.type === 'text') || frame.method === 'item/agentMessage/delta';
    fs.writeSync(1, line);
    if (started && stage === 'invalid') fs.writeSync(1, 'malformed\\n');
    if (started && stage === 'half') fs.writeSync(1, '{"type":');
    if (started && ['before', 'invalid', 'half'].includes(stage)) process.exit(1);
    if (tool && stage === 'tool') process.exit(1);
    if (answer && stage === 'after') process.exit(1);
    return true;
  };
}
`;
}

async function host() {
  const cwd = await mkdtemp(join(tmpdir(), 'scripted-conversation-'));
  // The staged OpenCode plugin imports its sibling JS module in a separate Node process.
  const entry = new URL('../../../../agent-runtime/dist/index.js', import.meta.url);
  const { createAgentRuntimeBindings, createNativeAgentRuntime } = await import(entry.href) as typeof import('@jini-ai/agent-runtime');
  const replies = Array.from({ length: 16 }, (_, i) => ({ text: 'Section ' + (i + 1) + ' reviewed.',
    operations: i % 4 === 2 ? [{ kind: 'delete' as const, path: 'draft-' + i }] : [] }));
  const claude = liveAgentFixture({ engine: 'claude', replies });
  const codex = liveAgentFixture({ engine: 'codex', replies });
  for (const [name, fixture] of [['claude', claude], ['codex', codex]] as const) {
    const code = '#!' + process.execPath + '\nprocess.argv[1]=' + JSON.stringify(fixture.path)
      + ';const fs=require("node:fs");process.env.JINI_LIVE_FIXTURE_SCRIPT=fs.readFileSync('
      + JSON.stringify(join(cwd, name + '.json')) + ',"utf8");'
      + 'fs.appendFileSync(' + JSON.stringify(join(cwd, name + '.log')) + ',JSON.stringify(process.argv.slice(2))+"\\n");'
      + crashScript(join(cwd, name + '.stage'))
      + 'import(process.argv[1]);';
    await writeFile(join(cwd, name), code, { mode: 0o755 });
  }
  for (let i = 2; i < 16; i += 4) await writeFile(join(cwd, 'draft-' + i), 'revision');
  const image = join(cwd, 'sample.png');
  await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
  for (const name of ['claude', 'codex']) await writeFile(join(cwd, name + '.json'), JSON.stringify(replies));
  const hostEnv = { HOME: join(cwd, 'home'), PATH: cwd + ':' + dirname(process.execPath) };
  await mkdir(hostEnv.HOME);
  const native = createNativeAgentRuntime({ env: hostEnv });
  const open = () => openSqliteEventLog({ file: join(cwd, 'events.db'), open: (file, settings) => new Database(file, settings), clock: { nowMs: Date.now } });
  const eventLog = open();
  const lifecycle = createRunLifecycle({ eventLog });
  const decisions: boolean[] = [];
  const bindings = { lifecycle, hostEnv, runtime: nodeRuntime(), agentRuntime: createAgentRuntimeBindings({ runtime: native }) };
  const executor = createAgentExecutor(bindings, { nativeDeleteApproval: { requestApproval: async () => {
    const approved = decisions.length % 2 === 1;
    decisions.push(approved);
    return { approved, reason: approved ? 'Approved' : 'Declined' };
  } } });
  onTestFinished(async () => {
    await executor.closeLiveChats?.({ shutdown: true });
    await native.dispose({});
    await eventLog.close({});
    await rm(cwd, { recursive: true, force: true });
  });
  async function prepare(agentId: Agent, index: number, stage: Stage) {
    if (agentId === 'opencode') {
      await writeFile(join(cwd, agentId), openCodeScript(index, stage), { mode: 0o755 });
    } else {
      // A model or effort change can start a fresh process midway through the conversation.
      await writeFile(join(cwd, agentId + '.stage'), stage);
      await writeFile(join(cwd, agentId + '.json'), JSON.stringify(replies.slice(index - 1)));
    }
  }
  async function run(agentId: Agent, index: number, stage: Stage = 'normal', selection: { model?: string; reasoning?: string } = {}) {
    await prepare(agentId, index, stage);
    const text = 'Section ' + index + ' reviewed.';
    const { run } = await lifecycle.start({ contextRef: 'review' }, { agentId, inactivityTimeoutMs: 5000 });
    const runId = run.id;
    const events: RunProtocolEvent[] = [];
    await lifecycle.stream({ runId, onEvent: e => {
      events.push(e);
      if (stage === 'stop' && e.kind === 'agent' && e.payload.type === 'tool_use') void lifecycle.cancel({ runId });
    } });
    await executor.run({ runId, agentId, cwd, prompt: 'Review section ' + index }, {
      filesystemRoot: cwd,
      imagePaths: index % 5 === 0 ? [image] : [],
      liveChat: agentId === 'opencode' ? false : { chatId: 'review', workspaceId: 'one', principalId: 'owner' },
      nativeCapabilities: { userSettings: true, userMcp: true },
      model: selection.model ?? models[agentId],
      ...(selection.reasoning && { reasoning: selection.reasoning }),
    });
    const status = await lifecycle.waitForTerminal({ runId });
    if (stage !== 'normal') {
      expect(status.state).toBe(stage === 'stop' ? 'cancelled' : 'failed');
      expect(events.filter(e => e.kind === 'end')).toHaveLength(1);
      return { runId, events };
    }
    expect(status.state, JSON.stringify(events).slice(-1200)).toBe('succeeded');
    const answer = events.flatMap(e => e.kind === 'agent' && e.payload.type === 'text_delta' ? [e.payload.delta] : []).join('');
    expect(answer, JSON.stringify(events).slice(-1200)).toBe(text);
    return { runId, events };
  }
  return { run, open, decisions, launches: (name: Agent) => readFile(join(cwd, name + '.log'), 'utf8') };
}

it.each(agents)('replays a scripted %s conversation', async agent => {
  const { run, open, decisions } = await host();
  const history = [];
  for (let i = 1; i <= 16; i++) history.push(await run(agent, i));
  expect(decisions).toEqual([false, true, false, true]);
  const receipts = history.flatMap(({ events }) => events.flatMap(event =>
    event.kind === 'agent' && event.payload.type === 'tool_result' ? [event.payload.isError] : []));
  const results = history.flatMap(({ events }) => events.filter(e => e.kind === 'agent' && e.payload.type === 'tool_result'));
  expect(receipts, JSON.stringify(results)).toEqual([true, false, true, false]);
  const log = open();
  try {
    const restored = createRunLifecycle({ eventLog: log });
    await restored.rehydrate({});
    for (const { runId, events } of history) {
      const replay: RunProtocolEvent[] = [];
      await restored.stream({ runId, onEvent: e => replay.push(e) });
      expect(replay).toEqual(JSON.parse(JSON.stringify(events)));
    }
  } finally { await log.close({}); }
});

it.each(['before', 'tool', 'after', 'invalid', 'half', 'stop'] as const)('recovers after a scripted %s interruption', async stage => {
  const { run } = await host();
  const { events } = await run('opencode', 1, stage);
  if (stage === 'after') expect(events).toContainEqual(expect.objectContaining({ kind: 'agent',
    payload: expect.objectContaining({ type: 'text_delta', delta: 'Section 1 reviewed.' }) }));
  await run('opencode', 2);
});

it('runs two conversations concurrently and changes agent on a follow-up', async () => {
  const { run } = await host();
  const [first, second] = await Promise.all([run('claude', 1), run('opencode', 2)]);
  expect(first.runId).not.toBe(second.runId);
  await run('codex', 1);
});

it('reports a missing selection and accepts a listed model on the next run', async () => {
  const { run } = await host();
  await run('opencode', 1);
  await expect(run('opencode', 2, 'normal', { model: 'openai/retired' })).rejects.toThrow(/unavailable/);
  await run('opencode', 2);
});

it('accepts an effort change on a follow-up', async () => {
  const { run, launches } = await host();
  await run('codex', 1, 'normal', { reasoning: 'low' });
  await run('codex', 2, 'normal', { reasoning: 'high' });
  const args = await launches('codex');
  expect(args).toContain('low');
  expect(args).toContain('high');
});

const interruptions = ['before', 'tool', 'after', 'invalid', 'half'] as const;
it.each((['claude', 'codex'] as const).flatMap(agent => interruptions.map(stage => ({ agent, stage }))))(
  'finishes once after the $agent process dies at $stage and starts a follow-up', async ({ agent, stage }) => {
    const { run } = await host();
    const { events } = await run(agent, stage === 'tool' ? 3 : 1, stage);
    if (stage === 'after') expect(events).toContainEqual(expect.objectContaining({ kind: 'agent',
      payload: expect.objectContaining({ type: 'text_delta', delta: 'Section 1 reviewed.' }) }));
    if (stage === 'tool') expect(events.some(e => e.kind === 'agent' && e.payload.type === 'tool_use')).toBe(true);
    await run(agent, 4);
  });
