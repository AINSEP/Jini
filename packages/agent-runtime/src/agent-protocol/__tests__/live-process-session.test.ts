import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createStdioLiveSession } from '../live-process-session.js';

describe('duplex stream JSON', () => {
  it('routes two results through the same child and terminates on idle sleep', async () => {
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdout, stderr: new PassThrough(), exitCode: null, signalCode: null });
    const terminateChild = vi.fn(async () => {});
    let sleep: (() => void) | undefined;
    const session = createStdioLiveSession({
      streams: { claude: vi.fn() },
      chat: { workspaceId: 'workspace', principalId: 'owner', chatId: 'chat' },
      address: 'chat', config: 'same-policy', requiredServerName: 'jini', setOwner: vi.fn(),
      live: { idleMs: 900_000, scheduler: { schedule: ({ callback }) => {
        sleep = callback;
        return () => { sleep = undefined; };
      } }, pool: { touch: vi.fn() }, record: vi.fn(), revoke: undefined },
      forget: vi.fn(), launchError: vi.fn(), warn: vi.fn(), observeChild: () => () => {}, terminateChild,
      clearRun: vi.fn(), adoptScratch: () => undefined, cleanupScratch: vi.fn(),
      onCancelRequested: () => () => {}, reportUnavailableServer: vi.fn(),
      scanControl: ({ feed }) => {
        let buffered = '';
        return { scanControlLines(chunk) {
          const lines = (buffered + chunk).split('\n');
          buffered = lines.pop()!;
          lines.forEach(feed);
        }, flushControlTail() { feed(buffered); } };
      },
    });
    const process = child as unknown as ChildProcess;
    session.start({ child: process, runId: 'one', release: vi.fn() });
    for (const runId of ['one', 'two']) {
      const bound = await session.bind({ input: { runId }, launch: { config: 'same-policy', servers: {}, invocation: { args: [] } }, staged: { closeToolConnection: undefined } });
      const finish = vi.fn(async () => {});
      const onStdout = vi.fn();
      expect(bound?.child).toBe(process);
      expect(bound?.turn.promptInputFormat).toBe('stream-json');
      bound!.turn.attach({ stdout: onStdout, stderr: vi.fn(), fail: vi.fn(), finish });
      const frame = JSON.stringify({ type: 'result', session_id: 'upstream', result: runId }) + '\n';
      stdout.write(frame.slice(0, 10));
      expect(finish).not.toHaveBeenCalled();
      stdout.write(frame.slice(10));
      await session.whenIdle();
      expect(finish).toHaveBeenCalledExactlyOnceWith(0, null);
      expect(onStdout).toHaveBeenCalledExactlyOnceWith(frame);
    }
    expect(terminateChild).not.toHaveBeenCalled();
    sleep!();
    await session.stop();
    expect(terminateChild).toHaveBeenCalledExactlyOnceWith({ child: process, runId: 'two' });
  });
});
