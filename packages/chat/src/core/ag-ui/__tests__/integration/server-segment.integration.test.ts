import { expect, it } from 'vitest';
import { EventSchemas } from '@ag-ui/core/schemas';
import { createAgUiSseWriter, createAgUiTextSegment } from '../../server.js';

function fixture(parentRunId?: string) {
  const chunks: string[] = [];
  const writer = createAgUiSseWriter({
    encoder: { getContentType: () => 'text/event-stream', encodeSSE: (event) => `data: ${JSON.stringify(EventSchemas.parse(event))}\n\n` },
    write: ({ chunk }) => { chunks.push(chunk); },
  });
  const segment = createAgUiTextSegment({ threadId: 'thread', runId: 'run', writeEvent: writer.writeEvent,
    ids: { next: ({ prefix, ordinal }) => `${prefix}-${ordinal}` }, customEventNames: { usage: 'usage', status: 'status', extensionPrefix: 'ext.' },
    copy: { noReply: 'No visible answer.', interrupted: 'Stream stopped.' },
  }, parentRunId ? { parentRunId } : {});
  return { segment, writer, chunks, events: () => chunks.map(chunk => JSON.parse(chunk.slice(6))) };
}

it('writer preserves ordered wire frames and writes one terminal', () => {
  const { segment, writer, chunks, events } = fixture('parent');
  segment.start({});
  segment.text({ delta: '  ' });
  segment.text({ delta: 'hello' });
  segment.custom({ name: 'directive', value: { key: 1 } });
  segment.toolCall({ toolCallId: 'tool', toolCallName: 'page', args: '{}' });
  segment.finish({ outcome: { kind: 'ok', reason: 'end_turn' } });
  segment.text({ delta: 'late' });
  segment.settle({});
  expect(writer.contentType).toBe('text/event-stream');
  expect(chunks.every(chunk => chunk.startsWith('data: ') && chunk.endsWith('\n\n'))).toBe(true);
  expect(events()).toEqual([
    { type: 'RUN_STARTED', threadId: 'thread', runId: 'run', parentRunId: 'parent' },
    { type: 'TEXT_MESSAGE_START', messageId: 'msg-1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg-1', delta: '  hello' },
    { type: 'CUSTOM', name: 'directive', value: { key: 1 } },
    { type: 'TOOL_CALL_START', toolCallId: 'tool', toolCallName: 'page', parentMessageId: 'msg-1' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'tool', delta: '{}' },
    { type: 'TOOL_CALL_END', toolCallId: 'tool' },
    { type: 'TEXT_MESSAGE_END', messageId: 'msg-1' },
    { type: 'RUN_FINISHED', threadId: 'thread', runId: 'run', result: { reason: 'end_turn' } },
  ]);
});

it('a silent segment emits the configured no-reply error', () => {
  const { segment, events } = fixture();
  segment.start({});
  segment.text({ delta: '\n ' });
  segment.finish({ outcome: { kind: 'ok', reason: 'stop' } });
  expect(events()).toEqual([{ type: 'RUN_STARTED', threadId: 'thread', runId: 'run' },
    { type: 'RUN_ERROR', message: 'No visible answer.', code: 'NO_REPLY' }]);
});

it('starts once and ignores all writes after a terminal without requiring an error code', () => {
  const { segment, events } = fixture();
  segment.start({});
  segment.start({});
  segment.toolCall({ toolCallId: 'early', toolCallName: 'lookup', args: '{"id":7}' });
  segment.finish({ outcome: { kind: 'error', message: 'Provider unavailable.' } });
  segment.start({});
  segment.custom({ name: 'late', value: 1 });
  segment.toolCall({ toolCallId: 'late', toolCallName: 'write', args: '{}' });
  expect(events()).toEqual([
    { type: 'RUN_STARTED', threadId: 'thread', runId: 'run' },
    { type: 'TOOL_CALL_START', toolCallId: 'early', toolCallName: 'lookup' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'early', delta: '{"id":7}' },
    { type: 'TOOL_CALL_END', toolCallId: 'early' },
    { type: 'RUN_ERROR', message: 'Provider unavailable.' },
  ]);
});

it('closes text before a public failure, interrupt or interrupted settle', () => {
  const error = fixture();
  error.segment.text({ delta: 'partial' });
  error.segment.finish({ outcome: { kind: 'error', message: 'Public error.', code: 'PUBLIC' } });
  expect(error.events().slice(-2)).toEqual([{ type: 'TEXT_MESSAGE_END', messageId: 'msg-1' },
    { type: 'RUN_ERROR', message: 'Public error.', code: 'PUBLIC' }]);
  const pause = fixture();
  pause.segment.text({ delta: 'partial' });
  pause.segment.interrupt({ interrupt: { id: 'approval', reason: 'confirmation' } });
  pause.segment.settle({});
  expect(pause.events().slice(-2)).toEqual([{ type: 'TEXT_MESSAGE_END', messageId: 'msg-1' },
    { type: 'RUN_FINISHED', threadId: 'thread', runId: 'run', outcome: { type: 'interrupt', interrupts: [{ id: 'approval', reason: 'confirmation' }] } }]);
  const lost = fixture();
  lost.segment.settle({});
  expect(lost.events()).toEqual([{ type: 'RUN_ERROR', message: 'Stream stopped.', code: 'INTERRUPTED' }]);
});
