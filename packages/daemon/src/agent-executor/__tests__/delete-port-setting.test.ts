/** What each of the person's two delete switches does to a run's delete card. */
import { describe, expect, it, vi } from 'vitest';

import type { AgentBehaviorSettings } from '@jini-ai/core/settings';
import { agentBehaviorGuidance } from '../launch-configuration.js';
import { runDeletePort, waivesDeleteCard } from '../live-chat/binding.js';

type Behavior = Parameters<typeof waivesDeleteCard>[0]['agentBehavior'];
const behavior = (values: Record<string, boolean>) => values as unknown as Behavior;
const off = behavior({});
const missingCard = behavior({ allowDeleteWithoutApproval: true });
const never = behavior({ allowDeleteWithoutAsking: true });

describe('delete switches for one run', () => {
  it('lets a run go without a card for either switch; an unattended one only for delete without asking', () => {
    expect([off, missingCard, never].map(agentBehavior => waivesDeleteCard({ agentBehavior }))).toEqual([false, true, true]);
    expect([missingCard, never].map(agentBehavior => waivesDeleteCard({ approvals: 'unattended', agentBehavior }))).toEqual([false, true]);
  });

  it('answers the card itself only for delete without asking, keeping the host path check', async () => {
    const validatePath = vi.fn(async () => ({ ok: true as const }));
    const port = { requestApproval: vi.fn(async () => ({ approved: false })), validatePath };
    expect(runDeletePort(port, { agentBehavior: missingCard })).toBe(port);
    expect(runDeletePort(port, { agentBehavior: off })).toBe(port);
    expect(runDeletePort(port, { approvals: 'unattended', agentBehavior: missingCard })).toBe(port);
    expect(runDeletePort(undefined, { agentBehavior: never })).toBeUndefined();

    const unattended = runDeletePort(port, { approvals: 'unattended', agentBehavior: never })!;
    await expect(unattended.requestApproval({ mode: 'targets', targets: [] }, {} as never)).resolves.toEqual({ approved: true });
    const answering = runDeletePort(port, { agentBehavior: never })!;
    const context = { workspaceRoot: '/work', signal: new AbortController().signal, turnId: 'turn' };
    await expect(answering.requestApproval({ mode: 'targets', targets: [] }, context)).resolves.toEqual({ approved: true });
    expect(port.requestApproval).not.toHaveBeenCalled();
    await answering.validatePath?.('/work/file', context as never);
    expect(validatePath).toHaveBeenCalledOnce();
  });
});

it('adds no browser guidance for a preference that was not stated', () => {
  expect(agentBehaviorGuidance({ allowDeleteWithoutApproval: true } as AgentBehaviorSettings)).toBeUndefined();
  expect(agentBehaviorGuidance({ askBeforeBrowserPosting: false } as AgentBehaviorSettings)).toContain('You do not need a separate');
  expect(agentBehaviorGuidance({ reuseExistingItem: true } as AgentBehaviorSettings)).toMatch(/^Before creating an item/);
});
