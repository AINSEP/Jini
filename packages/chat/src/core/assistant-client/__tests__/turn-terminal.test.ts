import { describe, expect, it, vi } from 'vitest';
import { followDurableRun } from '../durable-run-subscription.js';
import type { ChatMessage } from '../../messages.js';
import type { RunNotices } from '../../run-events/entry.js';

const notice = { kind: 'status' as const, code: 'notice', label: 'Notice' };
const notices: RunNotices = { toolStepLimit: notice, interrupted: notice, neverStarted: notice,
  canceledLabel: 'Canceled', failedLabel: 'Failed', terminalDetail: () => 'Ended' };

describe('durable terminal notification', () => {
  it.each(['succeeded', 'failed', 'canceled'] as const)('publishes the saved %s outcome before stream cleanup', async status => {
    const order: string[] = [];
    const events = [{ kind: 'text' as const, text: 'Saved answer' }];
    const saved: ChatMessage = { id: 'reply', role: 'assistant', content: 'Saved answer', runId: 'run', runStatus: status, events };
    const onTerminal = vi.fn(() => { order.push('terminal'); });
    const onDone = vi.fn();
    let poll = () => {};
    followDurableRun({ runId: 'run', handlers: { onTerminal, onEvent: vi.fn(), onError: vi.fn(), onDone },
      ports: { read: async () => saved, stream: () => () => { order.push('cleanup'); }, schedule: ({ work }) => { poll = work; return () => {}; } },
      bindings: new Map(), notices,
    });
    poll();
    await Promise.resolve();
    await Promise.resolve();
    expect(onTerminal).toHaveBeenCalledExactlyOnceWith({ runId: 'run', status, events });
    expect(order).toEqual(['terminal', 'cleanup']);
    expect(onDone).toHaveBeenCalledExactlyOnceWith(events);
  });
});
