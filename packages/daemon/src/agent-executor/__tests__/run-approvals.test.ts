import { describe, expect, it, vi } from 'vitest';
import type { ExecutorScope, MutableRunInput } from '../launch.js';
import { applyUnattendedPolicy, scopeForRunApprovals } from '../run-approvals.js';

const def = { id: 'agent' } as never;
const port = { approve: vi.fn(async () => ({ approved: true as const })) };
const deletes = { requestApproval: vi.fn(async () => ({ approved: true as const })) };

function scopeFor(strategies: Record<string, unknown>): ExecutorScope {
  return { agentRuntime: { strategies: { for: () => strategies } },
    options: { personalToolApproval: port, nativeDeleteApproval: deletes } } as unknown as ExecutorScope;
}

const runInput = (approvals?: MutableRunInput['approvals']): MutableRunInput =>
  ({ runId: 'run', agentId: 'agent', prompt: 'p', cwd: '/w', chromeIntegration: true,
    ...(approvals ? { approvals } : {}) });

describe('per-run approvals', () => {
  it('keeps the executor scope when the run names none', () => {
    const scope = scopeFor({});
    const input = runInput();
    expect(scopeForRunApprovals({ scope, input, def })).toBe(scope);
    applyUnattendedPolicy({ scope, input, def });
    expect(input.chromeIntegration).toBe(true);
    expect(input.nativeCapabilities).toBeUndefined();
  });

  it('replaces only the port given for the run', () => {
    const other = { approve: vi.fn(async () => ({ approved: false as const, reason: 'no' })) };
    const scoped = scopeForRunApprovals({ scope: scopeFor({}), input: runInput({ personalToolApproval: other }), def });
    expect(scoped.options.personalToolApproval).toBe(other);
    expect(scoped.options.nativeDeleteApproval).toBe(deletes);
  });

  it('keeps the executor port for a property passed as undefined', () => {
    const approvals = { personalToolApproval: undefined, nativeDeleteApproval: undefined } as unknown as MutableRunInput['approvals'];
    const scoped = scopeForRunApprovals({ scope: scopeFor({}), input: runInput(approvals), def });
    expect(scoped.options.personalToolApproval).toBe(port);
    expect(scoped.options.nativeDeleteApproval).toBe(deletes);
  });

  it('keeps the safe isolation fallback for an adapter without call hooks', async () => {
    const scope = scopeFor({ cliIsolation: { strictMcp: true } });
    const input = runInput('unattended');
    const scoped = scopeForRunApprovals({ scope, input, def });
    applyUnattendedPolicy({ scope: scoped, input, def });
    await expect(scoped.options.nativeDeleteApproval!.requestApproval({} as never, {} as never))
      .resolves.toMatchObject({ approved: false, reason: expect.stringContaining('Nobody is watching') });
    expect(deletes.requestApproval).not.toHaveBeenCalled();
    expect(input).toMatchObject({ liveChat: false, chromeIntegration: false, nativeCapabilities: { userMcp: false } });
    expect(scope.options.personalToolApproval).toBe(port);
  });

  it('retains browser access and personal servers when the adapter can hold calls', async () => {
    const host = scopeFor({ liveChatWire: { personalToolApproval: 'supported', nativeDeleteApproval: 'supported' }, cliIsolation: { strictMcp: true } });
    const classify = vi.fn(async () => ({ approved: true as const }));
    const scope = { ...host, options: { ...host.options, personalToolApproval: { ...port, approveUnattended: classify } } };
    const input = runInput('unattended');
    const scoped = scopeForRunApprovals({ scope, input, def });
    applyUnattendedPolicy({ scope: scoped, input, def });
    expect(input).toMatchObject({ chromeIntegration: true, liveChat: false });
    expect(input.nativeCapabilities).toBeUndefined();
    const call = { toolName: 'read_notes' } as never;
    await expect(scoped.options.personalToolApproval!.approve(call, {} as never)).resolves.toEqual({ approved: true });
    expect(classify).toHaveBeenCalledExactlyOnceWith(call);
    expect(port.approve).not.toHaveBeenCalled();
  });

  it('refuses personal calls in an unattended run whose CLI keeps its servers', async () => {
    const input = runInput('unattended');
    const scoped = scopeForRunApprovals({ scope: scopeFor({}), input, def });
    applyUnattendedPolicy({ scope: scoped, input, def });
    expect(input.nativeCapabilities).toBeUndefined();
    await expect(scoped.options.personalToolApproval!.approve({ toolName: 'send_mail' } as never, {} as never))
      .resolves.toEqual({ approved: false, reason: expect.stringContaining('PERSONAL_TOOL_UNATTENDED') });
    expect(port.approve).not.toHaveBeenCalled();
  });

  const never = { allowDeleteWithoutAsking: true } as NonNullable<MutableRunInput['agentBehavior']>;
  const unattendedWithoutAsking = (): MutableRunInput => ({ ...runInput('unattended'), agentBehavior: never });

  it('keeps the host delete port and tells the personal port while delete without asking is on', async () => {
    const approveUnattended = vi.fn(async () => ({ approved: true as const }));
    const host = scopeFor({});
    const scope = { ...host, options: { ...host.options, personalToolApproval: { ...port, approveUnattended } } };
    const scoped = scopeForRunApprovals({ scope, input: unattendedWithoutAsking(), def });
    expect(scoped.options.nativeDeleteApproval).toBe(deletes);
    const call = { toolName: 'delete_item' } as never;
    await scoped.options.personalToolApproval!.approve(call, {} as never);
    expect(approveUnattended).toHaveBeenCalledExactlyOnceWith(call, { deletesWithoutAsking: true });
  });

  it('approves only a plain delete for a personal port that cannot review unattended calls', async () => {
    const scoped = scopeForRunApprovals({ scope: scopeFor({}), input: unattendedWithoutAsking(), def });
    const check = (toolName: string) => scoped.options.personalToolApproval!.approve({ toolName } as never, {} as never);
    await expect(check('delete_item')).resolves.toEqual({ approved: true });
    for (const toolName of ['transfer_money', 'publish_item']) {
      await expect(check(toolName)).resolves.toMatchObject({ approved: false });
    }
    const refused = scopeForRunApprovals({ scope: scopeFor({}), input: runInput('unattended'), def });
    await expect(refused.options.personalToolApproval!.approve({ toolName: 'delete_item' } as never, {} as never))
      .resolves.toMatchObject({ approved: false });
    expect(port.approve).not.toHaveBeenCalled();
  });
});
