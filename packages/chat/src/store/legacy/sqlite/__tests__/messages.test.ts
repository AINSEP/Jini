import type { Database as SqliteDatabase } from 'better-sqlite3';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertConversation, getConversation } from '../conversations.js';
import {
  appendMessageAgentEvent, appendMessageStatusEvent, createMessageEventAppender, deleteMessage,
  getMessageTelemetryFinalizationState, listMessages, MessageConversationMismatchError, upsertMessage,
} from '../messages.js';
import { legacyFixture } from './legacy-fixture.js';

const Database = createRequire(new URL('../../../../../../db/package.json', import.meta.url))('better-sqlite3');
let db: SqliteDatabase;
beforeEach(() => {
  db = legacyFixture({ db: new Database(':memory:') });
  vi.spyOn(Date, 'now').mockReturnValue(1_000);
  for (const id of ['c', 'other']) insertConversation({ db, c: { id, projectId: 'p', createdAt: 1, updatedAt: 2 } });
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

describe('legacy message persistence', () => {
  it('round-trips all message metadata and JSON through independent reads', () => {
    const m = { id: 'm', role: 'assistant', content: 'answer', agentId: 'agent', agentName: 'Coder', runId: 'run', runStatus: 'succeeded',
      lastRunEventId: 'event-9', events: [{ kind: 'text', text: 'answer' }], attachments: [{ path: '/a', name: 'a', kind: 'file' }],
      sessionMode: 'plan', runContext: { model: 'model-x', nested: { n: 2 } }, createdAt: 123, startedAt: 130, endedAt: 155 };
    expect(upsertMessage({ db, conversationId: 'c', m })).toEqual(m);
    expect(listMessages({ db, conversationId: 'c' })).toEqual([m]);
    expect(getConversation({ db, id: 'c' })?.updatedAt).toBe(1_000);
    expect(listMessages({ db, conversationId: 'other' })).toEqual([]);
  });

  it('assigns positions independent of clocks and keeps the original position and creation time on update', () => {
    for (const [id, createdAt] of [['z', 900], ['a', 100], ['middle', 500]] as const) {
      upsertMessage({ db, conversationId: 'c', m: { id, role: 'assistant', content: id, createdAt } });
    }
    upsertMessage({ db, conversationId: 'c', m: { id: 'z', role: 'assistant', content: 'revised', createdAt: 999 } });
    expect(listMessages({ db, conversationId: 'c' }).map(m => [m.id, m.content, m.createdAt])).toEqual([
      ['z', 'revised', 900], ['a', 'a', 100], ['middle', 'middle', 500],
    ]);
    expect(db.prepare('SELECT id, position FROM messages ORDER BY position').all()).toEqual([
      { id: 'z', position: 0 }, { id: 'a', position: 1 }, { id: 'middle', position: 2 },
    ]);
  });

  it('uses the clock for absent or invalid creation times and omits unset metadata on read', () => {
    for (const [id, createdAt] of [['absent', undefined], ['invalid', Infinity]] as const) {
      expect(upsertMessage({ db, conversationId: 'c', m: { id, role: 'assistant', content: '', createdAt, sessionMode: 'invalid' } })).toEqual({
        id, role: 'assistant', content: '', createdAt: 1_000, agentId: undefined, agentName: undefined, runId: undefined,
        runStatus: undefined, lastRunEventId: undefined, events: undefined, attachments: undefined, sessionMode: undefined,
        runContext: undefined, startedAt: undefined, endedAt: undefined,
      });
    }
  });

  it.each(['chat', 'design', 'plan'])('preserves the %s message session mode', sessionMode => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: '', sessionMode } });
    expect(listMessages({ db, conversationId: 'c' }).map(m => m.sessionMode)).toEqual([sessionMode]);
  });

  it('rejects a global message id owned by another conversation without changing either transcript or activity', () => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: 'original' } });
    vi.mocked(Date.now).mockReturnValue(2_000);
    const write = () => upsertMessage({ db, conversationId: 'other', m: { id: 'm', role: 'assistant', content: 'overwrite' } });
    expect(write).toThrow(MessageConversationMismatchError);
    expect(write).toThrow('upsertMessage: message id "m" belongs to a different conversation ("c"), not "other"');
    expect(write).toThrow(expect.objectContaining({ name: 'MessageConversationMismatchError', messageId: 'm', actualConversationId: 'c', requestedConversationId: 'other' }));
    expect(listMessages({ db, conversationId: 'c' }).map(m => [m.id, m.content])).toEqual([['m', 'original']]);
    expect(listMessages({ db, conversationId: 'other' })).toEqual([]);
    expect(getConversation({ db, id: 'c' })?.updatedAt).toBe(1_000);
    expect(getConversation({ db, id: 'other' })?.updatedAt).toBe(2);
  });

  it('rolls back an insert if its parent conversation does not exist', () => {
    expect(() => upsertMessage({ db, conversationId: 'missing', m: { id: 'm', role: 'assistant', content: 'orphan' } })).toThrow('FOREIGN KEY constraint failed');
    expect(db.prepare('SELECT id FROM messages').all()).toEqual([]);
    expect(getConversation({ db, id: 'c' })?.updatedAt).toBe(2);
  });

  it('latches telemetry finalization once, including across later nonfinal and final writes', () => {
    expect(getMessageTelemetryFinalizationState({ db, messageId: 'm' })).toEqual({ exists: false, finalizedAt: null });
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: 'draft' } });
    expect(getMessageTelemetryFinalizationState({ db, messageId: 'm' })).toEqual({ exists: true, finalizedAt: null });
    vi.mocked(Date.now).mockReturnValue(2_000);
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: 'done', telemetryFinalized: true } });
    expect(getMessageTelemetryFinalizationState({ db, messageId: 'm' })).toEqual({ exists: true, finalizedAt: 2_000 });
    vi.mocked(Date.now).mockReturnValue(3_000);
    for (const telemetryFinalized of [false, true]) {
      upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: 'settled', telemetryFinalized } });
      expect(getMessageTelemetryFinalizationState({ db, messageId: 'm' })).toEqual({ exists: true, finalizedAt: 2_000 });
    }
    upsertMessage({ db, conversationId: 'c', m: { id: 'born-final', role: 'assistant', content: 'final', telemetryFinalized: true } });
    expect(getMessageTelemetryFinalizationState({ db, messageId: 'born-final' })).toEqual({ exists: true, finalizedAt: 3_000 });
  });

  it('persists sanitized user text and emits only the redaction signal after the write', () => {
    const incoming = { id: 'u', role: 'user', content: 'sensitive prose' };
    const redactUserText = vi.fn(() => ({ text: '[removed]', secretRedacted: true, count: 2 }));
    const onSecretRedacted = vi.fn(() => {
      expect(listMessages({ db, conversationId: 'c' }).map(m => m.content)).toEqual(['[removed]']);
    });
    const saved = upsertMessage({ db, conversationId: 'c', m: incoming }, { redactUserText, onSecretRedacted });
    expect(saved).toMatchObject({ id: 'u', content: '[removed]', secretRedaction: { secretRedacted: true, count: 2 } });
    expect(redactUserText.mock.calls).toEqual([[{ text: 'sensitive prose' }]]);
    expect(onSecretRedacted.mock.calls).toEqual([[{ secretRedacted: true, count: 2 }]]);
    expect(incoming.content).toBe('sensitive prose');
  });

  it('uses the default credential guard without requiring a notification callback', () => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'u', role: 'user', content: 'password=Hx7short' } });
    expect(listMessages({ db, conversationId: 'c' }).map(m => m.content)).toEqual(['password=[token removed]']);
  });

  it('does not notify for clean user input or redact assistant output', () => {
    const redactUserText = vi.fn(() => ({ text: 'clean', secretRedacted: false, count: 0 }));
    const onSecretRedacted = vi.fn();
    const options = { redactUserText, onSecretRedacted };
    upsertMessage({ db, conversationId: 'c', m: { id: 'u', role: 'user', content: 'clean' } }, options);
    upsertMessage({ db, conversationId: 'c', m: { id: 'a', role: 'assistant', content: 'assistant output' } }, options);
    expect(redactUserText.mock.calls).toEqual([[{ text: 'clean' }]]);
    expect(onSecretRedacted.mock.calls).toEqual([]);
    expect(listMessages({ db, conversationId: 'c' }).map(m => [m.id, m.content])).toEqual([['u', 'clean'], ['a', 'assistant output']]);
  });

  it('round-trips folder receipts without changing path bytes', () => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'u', role: 'user', content: 'inspect', folders: ['/tmp/Project A', '/tmp/é'] } });
    expect(listMessages({ db, conversationId: 'c' })).toEqual([expect.objectContaining({ id: 'u', folders: ['/tmp/Project A', '/tmp/é'], events: [
      { kind: 'ext', name: 'user_message', data: { id: 'u', text: 'inspect', folders: ['/tmp/Project A', '/tmp/é'] } },
    ] })]);
  });

  it('returns null and emits no redaction notice when a trigger removes the written row', () => {
    db.exec('CREATE TRIGGER discard_message AFTER INSERT ON messages BEGIN DELETE FROM messages WHERE id = NEW.id; END;');
    const onSecretRedacted = vi.fn();
    expect(upsertMessage({ db, conversationId: 'c', m: { id: 'u', role: 'user', content: 'password=Hx7short' } }, { onSecretRedacted })).toBeNull();
    expect(listMessages({ db, conversationId: 'c' })).toEqual([]);
    expect(onSecretRedacted.mock.calls).toEqual([]);
  });

  it('deletes only the named message', () => {
    for (const id of ['remove', 'keep']) upsertMessage({ db, conversationId: 'c', m: { id, role: 'assistant', content: id } });
    deleteMessage({ db, id: 'remove' });
    deleteMessage({ db, id: 'absent' });
    expect(listMessages({ db, conversationId: 'c' }).map(m => [m.id, m.content])).toEqual([['keep', 'keep']]);
    expect(getMessageTelemetryFinalizationState({ db, messageId: 'remove' })).toEqual({ exists: false, finalizedAt: null });
  });
});

describe('legacy streamed events', () => {
  beforeEach(() => { upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: 'prefix:' } }); });

  it('trims status fields, deduplicates only adjacent identical statuses, and persists different details', () => {
    const append = (event: Record<string, unknown>) => appendMessageStatusEvent({ db, messageId: 'm', event });
    expect(append({ label: ' Loading ', detail: ' one ' })).toEqual([{ kind: 'status', label: 'Loading', detail: 'one' }]);
    append({ label: 'Loading', detail: 'one' });
    append({ label: 'Loading', detail: 'two' });
    append({ label: ' Done ', detail: ' ' });
    append({ label: 'Done' });
    appendMessageAgentEvent({ db, messageId: 'm', event: { kind: 'text', text: '+' } });
    append({ label: 'Done' });
    expect(listMessages({ db, conversationId: 'c' }).map(m => ({ content: m.content, events: m.events }))).toEqual([{
      content: 'prefix:+', events: [{ kind: 'status', label: 'Loading', detail: 'one' }, { kind: 'status', label: 'Loading', detail: 'two' }, { kind: 'status', label: 'Done' }, { kind: 'text', text: '+' }, { kind: 'status', label: 'Done' }],
    }]);
  });

  it.each([null, { label: '' }, { label: '  ' }, { label: 7 }, {}])('rejects an empty or nonstring status label %j without changing stored events', event => {
    expect(Reflect.apply(appendMessageStatusEvent, undefined, [{ db, messageId: 'm', event }])).toBeNull();
    expect(listMessages({ db, conversationId: 'c' }).map(m => [m.content, m.events])).toEqual([['prefix:', undefined]]);
  });

  it('returns null for events addressed to a missing message', () => {
    expect(appendMessageStatusEvent({ db, messageId: 'missing', event: { label: 'Running' } })).toBeNull();
    expect(appendMessageAgentEvent({ db, messageId: 'missing', event: { kind: 'text', text: 'delta' } })).toBeNull();
    expect(listMessages({ db, conversationId: 'c' }).map(m => m.content)).toEqual(['prefix:']);
  });

  it('streams text once per distinct adjacent event and preserves nontext events without appending content', () => {
    const append = (event: Record<string, unknown>) => appendMessageAgentEvent({ db, messageId: 'm', event });
    append({ kind: 'text', text: 'A' }); append({ kind: 'text', text: 'A' });
    append({ kind: 'status', label: 'Running' }); append({ kind: 'text', text: 'A' });
    append({ kind: 'text', text: 7 });
    expect(listMessages({ db, conversationId: 'c' }).map(m => ({ content: m.content, events: m.events }))).toEqual([{
      content: 'prefix:AA', events: [{ kind: 'text', text: 'A' }, { kind: 'status', label: 'Running' }, { kind: 'text', text: 'A' }, { kind: 'text', text: 7 }],
    }]);
  });

  it.each([null, 'text', {}, { kind: 7 }, { kind: '' }])('rejects malformed agent event %j without appending text', event => {
    expect(Reflect.apply(appendMessageAgentEvent, undefined, [{ db, messageId: 'm', event }])).toBeNull();
    expect(listMessages({ db, conversationId: 'c' }).map(m => [m.content, m.events])).toEqual([['prefix:', undefined]]);
  });

  it.each(['{bad', '{}', 'null'])('replaces non-array stored events %s when a status is appended', json => {
    db.prepare('UPDATE messages SET events_json = ?, attachments_json = ?, run_context_json = ? WHERE id = ?').run(json, '{bad', '{bad', 'm');
    expect(listMessages({ db, conversationId: 'c' }).map(m => [m.attachments, m.runContext])).toEqual([[undefined, undefined]]);
    expect(appendMessageStatusEvent({ db, messageId: 'm', event: { label: 'Recovered', detail: 7 } })).toEqual([{ kind: 'status', label: 'Recovered' }]);
    expect(listMessages({ db, conversationId: 'c' }).map(m => m.events)).toEqual([[{ kind: 'status', label: 'Recovered' }]]);
  });
});

// REGRESSION: this store masked user text but skipped the reply policy and stored events as streamed.
describe('legacy storage preparation', () => {
  const KEY = ['sk', 'x7Qp'.repeat(8)].join('-');
  // Like a real policy, it recognises a value only once enough of it has arrived.
  const redactAssistantReply = ({ text }: { text: string }) => text.replace(/sk-\w{8,}/g, '[gone]');
  const stored = () => JSON.stringify(db.prepare('SELECT content, events_json FROM messages').all());
  const longLine = { kind: 'raw', line: 'r'.repeat(5_000) };

  it('applies the reply policy and the persisted event form on upsert', () => {
    const events = [{ kind: 'text', text: `a ${KEY.slice(0, 9)}` }, { kind: 'text', text: KEY.slice(9) }, longLine];
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: `a ${KEY}`, events } }, { redactAssistantReply });
    expect(listMessages({ db, conversationId: 'c' })[0]).toMatchObject({ content: 'a [gone]', events: [{ kind: 'text', text: 'a [gone]' }, { kind: 'raw' }] });
    expect(stored()).toContain('truncated before persisting');
  });

  it('masks a value streamed in pieces, however it is split', () => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: '' } });
    for (const size of [1, 5, 11, 20]) {
      db.prepare("UPDATE messages SET content = '', events_json = NULL").run();
      const append = createMessageEventAppender({ db, messageId: 'm' }, { redactAssistantReply });
      const reply = `before ${KEY} after`;
      for (let at = 0; at < reply.length; at += size) append({ event: { kind: 'text', text: reply.slice(at, at + size) } });
      expect(listMessages({ db, conversationId: 'c' })[0]?.content).toBe('before [gone] after');
      expect(stored()).not.toContain('x7Qp');
    }
  });

  it('continues from what another writer stored, and repeats an adjacent event once', () => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: '' } });
    const append = createMessageEventAppender({ db, messageId: 'm' }, { redactAssistantReply });
    append({ event: { kind: 'text', text: 'one ' } });
    appendMessageStatusEvent({ db, messageId: 'm', event: { label: 'Saved' } });
    append({ event: { kind: 'text', text: 'two' } });
    append({ event: { kind: 'text', text: 'two' } });
    expect(listMessages({ db, conversationId: 'c' })[0]).toMatchObject({
      content: 'one two', events: [{ kind: 'text', text: 'one ' }, { kind: 'status', label: 'Saved' }, { kind: 'text', text: 'two' }],
    });
  });

  it('stores streamed events in the persisted form and still drops an adjacent repeat', () => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: '' } });
    appendMessageAgentEvent({ db, messageId: 'm', event: longLine });
    expect(appendMessageAgentEvent({ db, messageId: 'm', event: longLine })).toHaveLength(1);
    expect(stored()).toContain('truncated before persisting');
  });

  it('reads and extends a row written before this step existed', () => {
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: 'old' } });
    db.prepare('UPDATE messages SET events_json = ?').run(JSON.stringify([longLine, { kind: 'text', text: 'old' }]));
    expect(listMessages({ db, conversationId: 'c' })[0]?.events).toEqual([longLine, { kind: 'text', text: 'old' }]);
    appendMessageAgentEvent({ db, messageId: 'm', event: { kind: 'text', text: '!' } });
    expect(listMessages({ db, conversationId: 'c' })[0]?.content).toBe('old!');
  });
});
