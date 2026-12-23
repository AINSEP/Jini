import { expect, it, vi } from 'vitest';
import { askPersonalToolApproval, type PersonalToolDecision } from '@jini-ai/core';
import { personalToolBinding } from '../live-chat/personal-tools.js';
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
