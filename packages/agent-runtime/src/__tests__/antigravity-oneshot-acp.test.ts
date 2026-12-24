import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { attachAcpSession } from '../agent-protocol/acp/session.js';
import type { AttachAcpSessionOptions } from '../agent-protocol/acp/session-types.js';
import { antigravityAgentDef } from '../defs/antigravity/index.js';
import { antigravityVersionRefusal } from '../defs/antigravity/version-floor.js';
import type { execAgentFile } from '../invocation.js';
import { strategiesForDef } from '../runtime-strategies.js';

const oneShot = strategiesForDef({ def: antigravityAgentDef }).headlessOneShot!;

class FakeStdin extends EventEmitter {
  writes: string[] = [];
  write(chunk: string) { this.writes.push(chunk); return true; }
  end() {}
}
class FakeChild extends EventEmitter {
  stdin = new FakeStdin();
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  kill() { return true; }
}

type Policy = { permissionMode: 'bypass' | 'restricted'; cliParity?: boolean; nativeToolAccess?: boolean };

/** Asks for one tool in a fresh session and returns the option answered with, and what was reported. */
function answerFor({ policy, fixedPermission, kinds = ['allow_once', 'allow_always', 'reject_once'] }: {
  policy: Policy; fixedPermission?: AttachAcpSessionOptions['fixedPermission']; kinds?: readonly string[];
}) {
  const child = new FakeChild();
  const send = vi.fn();
  const controller = attachAcpSession({ child: child as never, prompt: 'hi', send }, {
    permissionMode: policy.permissionMode,
    ...(policy.cliParity ? { cliParity: true } : {}),
    ...(fixedPermission ? { fixedPermission } : {}),
  });
  const emit = (message: Record<string, unknown>) => child.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  emit({ id: 1, result: {} });
  emit({ id: 2, result: { sessionId: 's1' } });
  emit({ id: 9, method: 'session/request_permission', params: { sessionId: 's1',
    toolCall: { toolCallId: 'call-1', kind: 'execute' }, options: kinds.map(kind => ({ optionId: kind, kind })) } });
  const reply = JSON.parse(child.stdin.writes.at(-1)!) as { id: number; result: { outcome: { optionId?: string } } };
  controller.abort();
  expect(reply.id).toBe(9);
  return { optionId: reply.result.outcome.optionId, events: send.mock.calls.map(([event]) => event) };
}

const refusal = { event: 'agent', payload: { type: 'tool_result', toolUseId: 'call-1',
  content: expect.stringContaining('was refused'), isError: true } };

// The live chat answers as it always has. A one-shot run approves only where `agy -p` skipped approvals.
it.each<[string, Policy, string, string]>([
  ['bypass with cliParity', { permissionMode: 'bypass', cliParity: true }, 'allow_once', 'allow_once'],
  ['bypass alone', { permissionMode: 'bypass' }, 'allow_once', 'reject_once'],
  ['restricted', { permissionMode: 'restricted', cliParity: true }, 'reject_once', 'reject_once'],
  ['bypass with native tools off', { permissionMode: 'bypass', cliParity: true, nativeToolAccess: false }, 'allow_once', 'reject_once'],
])('%s', (_name, policy, live, headless) => {
  const liveAnswer = answerFor({ policy });
  expect(liveAnswer.optionId).toBe(live);
  expect(liveAnswer.events).not.toContainEqual(refusal);

  const oneShotAnswer = answerFor({ policy, fixedPermission: oneShot.permission(policy) });
  expect(oneShotAnswer.optionId).toBe(headless);
  if (headless === 'allow_once') expect(oneShotAnswer.events).not.toContainEqual(refusal);
  else expect(oneShotAnswer.events).toContainEqual(refusal);

  // One rule decides both the skip flag and the one-shot answer.
  expect(antigravityAgentDef.buildArgs({ prompt: 'hi', imagePaths: [] }, { options: policy })
    .includes('--dangerously-skip-permissions')).toBe(headless === 'allow_once');
});

it('never saves an allow rule for a one-shot run: an allow_always alone is refused and shown', () => {
  const answer = answerFor({ policy: { permissionMode: 'bypass', cliParity: true },
    fixedPermission: 'allow-once', kinds: ['allow_always', 'reject_once'] });
  expect(answer.optionId).toBe('reject_once');
  expect(answer.events).toContainEqual(refusal);
});

describe('agy version floor', () => {
  const env = { PATH: '/fake/bin' };
  const probing = (stdout: string) => vi.fn(async () => ({ stdout, stderr: '' })) as unknown as typeof execAgentFile;

  it('does not probe again when the detected version is new enough', async () => {
    const probe = probing('1.0.0\n');
    await expect(antigravityVersionRefusal({ launchPath: 'agy', env, cliVersion: '1.6.4' }, { probe })).resolves.toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it('names the installed version, the needed one and the update command', async () => {
    const message = await antigravityVersionRefusal({ launchPath: 'agy', env }, { probe: probing('1.5.30\n') });
    expect(message).toContain('1.5.30');
    expect(message).toContain('1.6.0');
    expect(message).toContain('`agy update`');
  });

  it('checks a remembered old version again, so an update takes effect at once', async () => {
    await expect(antigravityVersionRefusal({ launchPath: 'agy', env, cliVersion: '1.5.0' }, { probe: probing('1.6.0\n') }))
      .resolves.toBeNull();
  });

  it('lets a run try when the version cannot be read', async () => {
    const failing = vi.fn(async () => { throw new Error('spawn ENOENT'); }) as unknown as typeof execAgentFile;
    await expect(antigravityVersionRefusal({ launchPath: 'agy', env }, { probe: failing })).resolves.toBeNull();
    await expect(antigravityVersionRefusal({ launchPath: 'agy', env }, { probe: probing('unknown build\n') })).resolves.toBeNull();
  });
});
