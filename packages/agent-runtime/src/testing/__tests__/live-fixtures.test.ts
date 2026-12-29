import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveChatLaunchError, type DeleteApprovalPort, type Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createClaudeLiveSession } from '../../defs/claude/live-chat-session.js';
import { createCodexLiveSession } from '../../defs/codex/live-chat-session.js';
import type { liveAgentFixture, LiveFixtureEngine } from '../index.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function controlScanner({ feed }: { feed(line: string): void }) {
  let tail = '';
  return {
    scanControlLines(chunk: string) {
      const lines = (tail + chunk).split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) feed(line);
    },
    flushControlTail() { if (tail.trim()) feed(tail); },
  };
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const terminated = once(child, 'close');
  child.kill();
  await terminated;
}

async function launch(engine: LiveFixtureEngine, cwd: string) {
  const entry = new URL('../../../dist/testing/index.js', import.meta.url).href;
  const exported = await import(entry) as { liveAgentFixture: typeof liveAgentFixture };
  const fixture = exported.liveAgentFixture({
    engine,
    replies: [
      { text: 'first turn', operations: [{ kind: 'command', command: 'echo hello' }, { kind: 'delete', path: 'denied' }] },
      { text: 'second turn', operations: [{ kind: 'delete', path: 'approved', via: 'native' }] },
    ],
  });
  const args = engine === 'codex' ? ['app-server'] : ['-p', '--input-format', 'stream-json',
    '--output-format', 'stream-json', '--name', 'fixture', '--replay-user-messages'];
  const child = spawn(fixture.command, [...fixture.args, ...args], { cwd, env: { ...process.env, ...fixture.env } });
  cleanups.push(() => stopChild(child));
  await once(child, 'spawn');
  const create = engine === 'codex' ? createCodexLiveSession : createClaudeLiveSession;
  const session = create({
    chat: { chatId: 'chat', principalId: 'owner', workspaceId: 'workspace' },
    address: 'chat', config: 'test', requiredServerName: 'fixture', setOwner() {},
    live: { idleMs: 60_000, pool: { touch() {} }, record: vi.fn(), revoke: undefined,
      scheduler: { schedule: () => () => {} } },
    streams: { claude: () => ({ feed() {}, flush() {} }) }, forget() {},
    launchError: (message, code) => new LiveChatLaunchError(message, code),
    warn() {}, observeChild: () => () => {}, terminateChild: ({ child }) => stopChild(child),
    clearRun() {}, adoptScratch: () => undefined, cleanupScratch: async () => {},
    onCancelRequested: () => () => {}, reportUnavailableServer: async () => {}, scanControl: controlScanner,
  });
  session.start({ child, runId: 'one', release() {} });
  cleanups.push(() => session.stop());
  return { session, child, args };
}

it.each(['claude', 'codex'] as const)('the published %s fixture speaks its live transport and holds deletes for the host', async engine => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'live-agent-fixture-')));
  cleanups.push(() => rm(cwd, { recursive: true, force: true }));
  await Promise.all(['denied', 'approved'].map(name => writeFile(join(cwd, name), name)));
  const { session, child, args } = await launch(engine, cwd);
  const approve = vi.fn<DeleteApprovalPort['requestApproval']>(async proposal => {
    expect(proposal.mode).toBe('targets');
    if (proposal.mode !== 'targets') throw new Error('Expected a file approval');
    const [target] = proposal.targets;
    expect(target).toBeDefined();
    // The fixture must still be waiting for a protocol reply when the card opens.
    await access(target!.requestedPath);
    return { approved: target!.requestedPath === join(cwd, 'approved'), reason: 'Fixture decision' };
  });
  for (const [index, text] of ['first turn', 'second turn'].entries()) {
    const result = await session.bind({
      input: { runId: String(index), cwd },
      launch: { config: 'test', servers: {}, invocation: { args } },
      staged: { closeToolConnection: undefined, nativeDeleteApproval: { requestApproval: approve } },
    });
    expect(result?.child).toBe(child);
    const turn = result!.turn;
    const frames: Frame[] = [];
    const done = new Promise<number | null>((resolve, reject) => turn.attach({
      stdout(line) {
        const frame = JSON.parse(line) as Frame;
        frames.push(frame);
        // Claude's stream parser completes the turn after forwarding the result.
        if (frame.type === 'result') turn.complete();
      },
      stderr: chunk => reject(new Error(chunk.toString())),
      fail: message => reject(new Error(message)), finish: async code => { resolve(code); },
    }));
    if (turn.dispatch) turn.dispatch({ prompt: text, imagePaths: [] });
    else child.stdin.write(JSON.stringify({ type: 'user', uuid: turn.ownerMessageId,
      message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n');
    await expect(done).resolves.toBe(0);
    await session.whenIdle();
    expect(JSON.stringify(frames)).toContain(text);
    expect(approve).toHaveBeenCalledTimes(index + 1);
  }
  await expect(access(join(cwd, 'denied'))).resolves.toBeUndefined();
  await expect(access(join(cwd, 'approved'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 15_000);
