import { describe, expect, it } from 'vitest';
import { createFencedAgentSessionStore, type ResumeBindingPort, type ResumeBindingRow, type ResumeFence } from '../index.js';

const conversationId = 'conversation';
const fence = { agentId: 'codex', model: 'model', toolScope: 'scope', nativeStateNamespace: 'host-native-v1' };
const legacyKey = ({ fence: f }: { fence: ResumeFence }) => JSON.stringify([
  f.agentId, f.model, f.reasoning, f.toolScope, f.nativeStateNamespace,
]);

function fixture(key = legacyKey({ fence: { ...fence, reasoning: 'default' } }), omitKey = false) {
  const initial = { kind: 'legacy', conversationId, key: omitKey ? undefined : key, replyId: 'previous', sessionId: 'native' };
  let rows: readonly ResumeBindingRow[] = JSON.parse(JSON.stringify([initial]));
  let sequence = 0;
  const storage: ResumeBindingPort = {
    transact(change) {
      // Round trip through JSON to exercise the same row representation used by a durable host.
      const next = change(JSON.parse(JSON.stringify(rows)));
      rows = next.rows;
      return next.result;
    },
  };
  const connect = () => createFencedAgentSessionStore({
    storage, ids: { newId: () => String(++sequence) }, legacyKey: input => omitKey ? undefined : legacyKey(input),
  });
  return { connect, rows: () => rows };
}

describe('fenced agent sessions', () => {
  it('consumes the exact legacy tuple and lets only the current attempt publish a successor', () => {
    const { connect, rows } = fixture();
    const first = connect();
    const second = connect();
    const input = { conversationId, fence: { ...fence, reasoning: '' }, previousReplyId: 'previous' };
    const a = first.begin(input);
    expect(a.resumeSessionId).toBe('native');
    const b = second.begin(input);
    expect(b.resumeSessionId).toBeNull();
    first.finish({ binding: a.binding, replyId: 'stale', sessionId: 'stale' });
    second.finish({ binding: b.binding, replyId: 'next', sessionId: 'fresh' });
    expect(rows()).toEqual([{ conversationId, kind: 'current',
      fence: legacyKey({ fence: { ...fence, reasoning: 'default' } }), replyId: 'next', sessionId: 'fresh' }]);
    expect(first.begin({ ...input, fence: { ...fence, reasoning: 'high' }, previousReplyId: 'next' }).resumeSessionId).toBeNull();
    expect(second.begin({ ...input, previousReplyId: 'next' }).resumeSessionId).toBeNull();
  });

  it('rejects incomplete legacy identities and consumes lookups with the wrong reply', () => {
    const old = fixture(JSON.stringify([fence.agentId, fence.model, 'default', fence.toolScope])).connect();
    expect(old.begin({ conversationId, fence, previousReplyId: 'previous' }).resumeSessionId).toBeNull();
    const { connect, rows } = fixture();
    const store = connect();
    store.begin({ conversationId, fence, previousReplyId: 'other' });
    const next = store.begin({ conversationId, fence, previousReplyId: 'previous' });
    expect(next.resumeSessionId).toBeNull();
    store.finish({ binding: next.binding, sessionId: 'incomplete' });
    expect(rows()).toEqual([]);
  });
});

it.each([
  { reasoning: 'high' },
  { toolScope: 'changed' },
  { nativeStateNamespace: 'different' },
  { model: 'different' },
])('refuses a successor if the launch fence changes (%j)', changed => {
  const store = fixture().connect();
  const first = store.begin({ conversationId, fence, previousReplyId: 'previous' });
  expect(first.resumeSessionId).toBe('native');
  store.finish({ binding: first.binding, replyId: 'next', sessionId: 'fresh' });
  expect(store.begin({ conversationId, fence: { ...fence, ...changed }, previousReplyId: 'next' }).resumeSessionId).toBeNull();
});
