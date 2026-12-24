/** A CLI that needs Full CLI access to approve anything must refuse the same runs over ACP as in its one-shot form. */
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { antigravityAgentDef } from '../../../defs/antigravity/index.js';
import { attachAcpSession } from '../session.js';
import type { AttachAcpSessionOptions } from '../session-types.js';

class FakeReadable extends EventEmitter {
  setEncoding = vi.fn();
}

class FakeAcpChild extends EventEmitter {
  writes: string[] = [];
  stdin = Object.assign(new EventEmitter(), {
    write: (chunk: string) => { this.writes.push(chunk); return true; },
    end: () => {},
  });
  stdout = new FakeReadable();
  stderr = new FakeReadable();
  kill() {
    return true;
  }
}

const OPTIONS = [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }];

function start(options: Partial<AttachAcpSessionOptions>) {
  const child = new FakeAcpChild();
  const send = vi.fn();
  attachAcpSession({ child: child as never, prompt: 'hello', send, stageTimeoutMs: 0, ...options });
  const emit = (message: Record<string, unknown>) => child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  emit({ id: 1, result: {} });
  emit({ id: 2, result: { sessionId: 'sess-1' } });
  const ask = (toolCall: Record<string, unknown> = { toolCallId: 'call-1', kind: 'execute', rawInput: { command: 'ls' } }) =>
    emit({ id: 50, method: 'session/request_permission', params: { sessionId: 'sess-1', toolCall, options: OPTIONS } });
  const update = (fields: Record<string, unknown>) => emit({ method: 'session/update', params: { update: fields } });
  const chosen = () => child.writes.map((line) => JSON.parse(line)).find((message) => message.id === 50)?.result.outcome.optionId;
  const toolEvents = () => send.mock.calls.map(([event]) => event.payload as Record<string, unknown>)
    .filter((payload) => payload?.type === 'tool_use' || payload?.type === 'tool_result');
  return { ask, update, chosen, toolEvents };
}

describe('approvalsNeedCliParity', () => {
  it('refuses a bypass run without Full CLI access and shows the refusal once', () => {
    const run = start({ permissionMode: 'bypass', approvalsNeedCliParity: true });
    run.ask();
    run.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', kind: 'execute', status: 'failed' });

    expect(run.chosen()).toBe('no');
    expect(run.toolEvents()).toEqual([
      { type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_result', toolUseId: 'call-1', content: expect.stringContaining('Full CLI access'), isError: true },
    ]);
  });

  it('shows a refused tool of a kind that has no card of its own', () => {
    const run = start({ permissionMode: 'bypass', approvalsNeedCliParity: true });
    run.ask({ toolCallId: 'call-2', kind: 'other', title: 'save_note' });

    expect(run.toolEvents()).toEqual([
      { type: 'tool_use', id: 'call-2', name: 'Tool', input: { description: 'save_note' } },
      expect.objectContaining({ type: 'tool_result', toolUseId: 'call-2', isError: true }),
    ]);
  });

  it('allows a run with Full CLI access', () => {
    const run = start({ permissionMode: 'bypass', cliParity: true, approvalsNeedCliParity: true });
    run.ask();

    expect(run.chosen()).toBe('yes');
    expect(run.toolEvents()).toEqual([]);
  });

  it('leaves a CLI without the rule unchanged', () => {
    const run = start({ permissionMode: 'bypass' });
    run.ask();

    expect(run.chosen()).toBe('yes');
    expect(run.toolEvents()).toEqual([]);
  });

  it('lets a host permission handler decide', async () => {
    const run = start({
      permissionMode: 'bypass',
      approvalsNeedCliParity: true,
      onPermissionRequest: () => ({ outcome: 'selected', optionId: 'yes' }),
    });
    run.ask();

    await vi.waitFor(() => expect(run.chosen()).toBe('yes'));
    expect(run.toolEvents()).toEqual([]);
  });

  it.each([
    { cliParity: true, allowed: true },
    { cliParity: false, allowed: false },
  ])('agrees with the one-shot launch when cliParity is $cliParity', ({ cliParity, allowed }) => {
    const policy = { permissionMode: 'bypass' as const, cliParity };
    const args = antigravityAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { extraAllowedDirs: [], options: policy, runtimeContext: {} });
    const run = start({ ...policy, approvalsNeedCliParity: true });
    run.ask();

    expect(args.includes('--dangerously-skip-permissions')).toBe(allowed);
    expect(run.chosen()).toBe(allowed ? 'yes' : 'no');
  });
});
