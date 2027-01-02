import { describe, expect, it, vi } from 'vitest';
import { persistedEvents, prepareMessageForStorage, prepareMessageText, reportPreparedMessage } from '../index.js';
import { PERSISTED_RAW_LINE_CHARS } from '../persisted-events.js';

// Assembled at run time so no scanner mistakes the fixture for a real credential.
const KEY = ['sk', 'x7Qp'.repeat(8)].join('-');
const maskKey = ({ text }: { text: string }) => text.replaceAll(KEY, '[gone]');

describe('prepareMessageForStorage', () => {
  it('masks user text by default, keeps every other field, and reports without the text', () => {
    const message = { id: 'm', role: 'user', content: `use ${KEY}`, attachments: [{ path: '/a' }] };
    const prepared = prepareMessageForStorage({ message });
    expect(prepared).toEqual({ message: { ...message, content: 'use [token removed]' }, signal: { secretRedacted: true, count: 1 } });
    const onSecretRedacted = vi.fn();
    reportPreparedMessage(prepared, { onSecretRedacted });
    reportPreparedMessage(prepareMessageForStorage({ message: { role: 'user', content: 'hello' } }), { onSecretRedacted });
    expect(onSecretRedacted.mock.calls).toEqual([[{ secretRedacted: true, count: 1 }]]);
  });

  it('returns the same message when nothing changes, and leaves host-owned event shapes alone', () => {
    const plain = { role: 'user', content: 'hello' };
    const other = { role: 'assistant', content: 'x', events: [{ type: 'tool_use', input: 'y'.repeat(100_000) }] };
    expect(prepareMessageForStorage({ message: plain }).message).toBe(plain);
    expect(prepareMessageForStorage({ message: other }).message).toBe(other);
  });

  it('applies the reply policy to the joined text of split events, and stores the persisted event form', () => {
    const events = [
      { kind: 'text', text: `a ${KEY.slice(0, 9)}` }, { kind: 'status', label: 'Working' }, { kind: 'text', text: `${KEY.slice(9)} b` },
      { kind: 'raw', line: 'r'.repeat(PERSISTED_RAW_LINE_CHARS + 10) },
    ];
    const message = { role: 'assistant', content: `a ${KEY} b`, events };
    const { message: stored, signal } = prepareMessageForStorage({ message }, { redactAssistantReply: maskKey });
    expect(signal).toBeUndefined();
    expect(stored.content).toBe('a [gone] b');
    expect(stored.events.slice(0, 2)).toEqual([{ kind: 'text', text: 'a [gone] b' }, { kind: 'status', label: 'Working' }]);
    expect(JSON.stringify(stored.events)).toContain('truncated before persisting');
    expect(prepareMessageText({ message }, { redactAssistantReply: maskKey }).message.events.at(-1)).toEqual(events.at(-1));
    // Without a reply policy a reply is stored as written; only its events take the persisted form.
    expect(prepareMessageForStorage({ message }).message).toEqual({ ...message, events: persistedEvents(events as never) });
  });
});
