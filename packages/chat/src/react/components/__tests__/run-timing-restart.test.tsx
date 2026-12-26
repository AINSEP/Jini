import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fireEvent, screen } from '@testing-library/react';
import Database from 'better-sqlite3';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { expect, it, vi } from 'vitest';
import { savedRunTimings } from '../../../core/run-timing.js';
import { translateRunFrame, type RunNotices } from '../../../core/run-events/entry.js';
import { createAssistantRunFinalizer } from '../../../server/run-finalizer/entry.js';
import { createChatHistoryStore } from '../../../store/runtime/chat-history-store.js';
import { createChatRunLedger } from '../../../store/runtime/run-ledger.js';
import type { ChatDatabase } from '../../../store/runtime/kernel.js';
import { ensureChatHistoryTables } from '../../../store/sqlite/index.js';
import { RUN_DDL } from '../../../store/runtime/__tests__/runtime-fixture.js';
import { MessageRow } from '../MessageRow.js';
import { renderWithChatSurfaces } from '../../__tests__/fake-chat-surfaces.js';

const scope = { scopeId: 'scope', ownerKind: 'user', ownerId: 'owner' } as const;
const conversationId = 'conversation';
const runId = 'run-1';
const notices: RunNotices = {
  toolStepLimit: { kind: 'status', label: 'Tool limit' },
  interrupted: { kind: 'status', label: 'Interrupted' },
  neverStarted: { kind: 'status', label: 'Run unavailable' },
  canceledLabel: 'Canceled', failedLabel: 'Failed', terminalDetail: () => 'Run ended',
};

function frame(kind: string, ts: number, payload: Record<string, unknown>): string {
  return `event: ${kind}\ndata: ${JSON.stringify({ runId, kind, ts, payload })}\n\n`;
}

async function finishReply(db: InstanceType<typeof Database>) {
  const kernel = sqliteKernel<ChatDatabase>({ source: db });
  const required = { kernel, scope, isDaemonRunId: () => true };
  const history = createChatHistoryStore(required);
  await history.create({ id: conversationId });
  await history.appendMessage({ conversationId, message: { id: 'question', role: 'user', content: 'Look up an answer' } });
  const message = await history.appendMessage({ conversationId, message: {
    id: 'reply', role: 'assistant', runId, runStatus: 'running', content: '', startedAt: 1000,
  } });
  const prefix = frame('start', 1050, {}) + frame('agent', 1250, { type: 'text_delta', delta: 'Answer' });
  const rest = [
    frame('agent', 1300, { type: 'tool_use', id: 'tool', name: 'Lookup', input: {} }),
    frame('approval-wait', 1400, { id: 'a', pending: true }),
    frame('approval-wait', 1500, { id: 'b', pending: true }),
    frame('approval-wait', 1600, { id: 'a', pending: false }),
    frame('approval-wait', 1700, { id: 'b', pending: false }),
    frame('agent', 1800, { type: 'tool_result', toolUseId: 'tool', content: 'Found' }),
    frame('agent', 1810, { type: 'tool_use', id: 'echo', name: 'Echo', input: {}, delegatedToolUseId: 'tool' }),
    frame('end', 1900, { code: 0, status: 'succeeded' }),
  ].join('');
  const openEvents = vi.fn().mockResolvedValueOnce(new Response(prefix)).mockResolvedValueOnce(new Response(prefix + rest));
  const finalizer = createAssistantRunFinalizer({
    ...required, ledger: createChatRunLedger(required), daemon: { openEvents, runStatus: async () => 200 },
    translateRunFrame: (input, options) => translateRunFrame({ ...input, notices }, options),
    savedWorkNotice: 'Saved output is available', reconnectDelayMs: 0,
  });
  finalizer.watch({ principalId: scope.ownerId, conversationId, message: message! });
  await finalizer.idle();
  expect(openEvents).toHaveBeenCalledTimes(2);
}

it('shows recorded timings from a finished run after reconnecting the stream and reopening the database', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'run-timing-'));
  const path = join(directory, 'chat.sqlite');
  try {
    const writer = new Database(path);
    try {
      ensureChatHistoryTables({ db: writer });
      writer.exec(RUN_DDL);
      await finishReply(writer);
    } finally { writer.close(); }

    const reader = new Database(path);
    try {
      const kernel = sqliteKernel<ChatDatabase>({ source: reader });
      const [, reply] = await createChatHistoryStore({ kernel, scope, isDaemonRunId: () => true }).messages({ conversationId });
      expect(reply).toMatchObject({ content: 'Answer', runStatus: 'succeeded' });
      expect(savedRunTimings(reply!.events)).toEqual([{
        runId, queuedAt: 1000, startedAt: 1050, firstTokenAt: 1250, approvalWaitMs: 300,
        tools: [{ id: 'tool', name: 'Lookup', startedAt: 1300, endedAt: 1800 }],
      }]);
      renderWithChatSurfaces(<MessageRow message={reply!} />);
      const summary = screen.getByText('Run timing');
      fireEvent.click(summary);
      expect(summary.closest('details')).toHaveAttribute('open');
      expect(screen.getByText('Started').nextElementSibling?.firstElementChild).toHaveAttribute('datetime', new Date(1050).toISOString());
      expect(screen.getByText('Queued').nextElementSibling).toHaveTextContent('50 ms');
      expect(screen.getByText('First token').nextElementSibling).toHaveTextContent('200 ms');
      expect(screen.getByText('Approval wait').nextElementSibling).toHaveTextContent('300 ms');
      expect(screen.getByText('Lookup', { selector: 'dt' }).nextElementSibling).toHaveTextContent('500 ms');
    } finally { reader.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
