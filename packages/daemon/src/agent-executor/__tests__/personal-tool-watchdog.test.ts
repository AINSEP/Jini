import { expect, it, vi } from 'vitest';
import { askPersonalToolApproval, type PersonalToolDecision } from '@jini-ai/core';
import { personalToolBinding } from '../live-chat/personal-tools.js';
import { sessionBinding } from '../live-chat/binding.js';
import type { ExecutorScope } from '../launch.js';

it.each(['timeout', 'withdrawal', 'answer'] as const)('resumes slow-run notices once after approval %s', async (end) => {
  vi.useFakeTimers();
  try {
    const lifecycle = { suspendSlowRunNotice: vi.fn(), resumeSlowRunNotice: vi.fn() };
    let settle!: (decision: PersonalToolDecision) => void;
    const personalToolApproval = { approve: vi.fn(() => new Promise<PersonalToolDecision>(resolve => { settle = resolve; })) };
    const scope = { lifecycle, options: { personalToolApproval } } as unknown as ExecutorScope;
    const binding = personalToolBinding({ scope, input: { runId: 'run' } })!;
    const withdrawal = new AbortController();
    const answer = askPersonalToolApproval({
      port: binding.approval,
      call: { callId: 'use', serverName: 'mail', toolName: 'send', input: {} },
      context: { conversationId: 'chat', principalId: 'owner', turnId: 'run', signal: withdrawal.signal },
    }, { timeoutMs: 10 });
    await Promise.resolve();
    expect(lifecycle.suspendSlowRunNotice).toHaveBeenCalledOnce();
    expect(lifecycle.resumeSlowRunNotice).not.toHaveBeenCalled();
    if (end === 'timeout') await vi.advanceTimersByTimeAsync(10);
    if (end === 'withdrawal') withdrawal.abort();
    if (end === 'answer') settle({ approved: true });
    expect((await answer).approved).toBe(end === 'answer');
    expect(lifecycle.resumeSlowRunNotice).toHaveBeenCalledExactlyOnceWith({ runId: 'run' });
    settle({ approved: true });
    withdrawal.abort();
    await Promise.resolve();
    expect(lifecycle.resumeSlowRunNotice).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('pauses the slow-run notice for a delete card until the wait ends', async () => {
  const lifecycle = { suspendSlowRunNotice: vi.fn(), resumeSlowRunNotice: vi.fn() };
<<<<<<< HEAD
  let answer!: (decision: { approved: boolean }) => void;
  const requestApproval = vi.fn(() => new Promise<{ approved: boolean }>(resolve => { answer = resolve; }));
  const scope = { lifecycle, options: { nativeDeleteApproval: { requestApproval } } } as unknown as ExecutorScope;
  const { staged } = sessionBinding({ scope, input: { runId: 'run' } as Parameters<typeof sessionBinding>[0]['input'],
=======
  let settle!: (decision: { approved: boolean }) => void;
  const requestApproval = vi.fn(() => new Promise<{ approved: boolean }>(resolve => { settle = resolve; }));
  const scope = { lifecycle, options: { nativeDeleteApproval: { requestApproval } } } as unknown as ExecutorScope;
  const { staged } = sessionBinding({ scope, input: { runId: 'run', agentId: 'runner', prompt: 'Review files', cwd: '.' },
>>>>>>> origin/fix/review-0748
    launch: {} as Parameters<typeof sessionBinding>[0]['launch'],
    staged: { prepared: { resources: {} } } as Parameters<typeof sessionBinding>[0]['staged'] });
  const controller = new AbortController();
  const pending = staged.nativeDeleteApproval!.requestApproval({ mode: 'targets', targets: [] },
    { turnId: 'run', workspaceRoot: '.', signal: controller.signal });
  expect(lifecycle.suspendSlowRunNotice).toHaveBeenCalledExactlyOnceWith({ runId: 'run' });
  expect(lifecycle.resumeSlowRunNotice).not.toHaveBeenCalled();
  controller.abort();
  expect(lifecycle.resumeSlowRunNotice).toHaveBeenCalledExactlyOnceWith({ runId: 'run' });
<<<<<<< HEAD
  answer({ approved: false });
=======
  settle({ approved: false });
>>>>>>> origin/fix/review-0748
  await pending;
  expect(lifecycle.resumeSlowRunNotice).toHaveBeenCalledOnce();
});
