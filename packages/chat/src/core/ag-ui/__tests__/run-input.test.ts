import { describe, expect, it } from 'vitest';
import { projectAgUiLaunchFields, readAgUiLaunchFields, resolveAgUiMessages, resolveAgUiRunInput, type AgUiRunBody } from '../run-input.js';

function ids() {
  let n = 0;
  return { newId: () => `id-${++n}` };
}
const parse = (body: AgUiRunBody, maxHistoryMessages = 40) => resolveAgUiRunInput({ body, maxHistoryMessages, ids: ids() });
const user = (content: string) => ({ role: 'user', content });

describe('resolveAgUiMessages', () => {
  it('keeps only non-empty user/assistant string turns; a non-array is empty', () => {
    const raw = [null, 3, { role: 'tool', content: 'x' }, { role: 'assistant', content: '' }, { role: 'user', content: ['x'] }, user('hi')];
    expect(resolveAgUiMessages({ raw, maxHistoryMessages: 40 })).toEqual([{ role: 'user', content: 'hi' }]);
    expect(resolveAgUiMessages({ raw: 'hi', maxHistoryMessages: 40 })).toEqual([]);
  });

  it('keeps the trailing messages when the history is over the host bound, and all of them at the bound', () => {
    const raw = ['a', 'b', 'c'].map(user);
    expect(resolveAgUiMessages({ raw, maxHistoryMessages: 2 }).map(m => m.content)).toEqual(['b', 'c']);
    expect(resolveAgUiMessages({ raw, maxHistoryMessages: 3 }).map(m => m.content)).toEqual(['a', 'b', 'c']);
  });
});

describe('resolveAgUiRunInput', () => {
  it('refuses a body with no messages, a non-array, or a history that does not end in a user turn', () => {
    expect(parse({})).toBeNull();
    expect(parse({ messages: 'hi' })).toBeNull();
    expect(parse({ messages: [user('hi'), { role: 'assistant', content: 'hello' }] })).toBeNull();
    expect(parse({ messages: [{ role: 'user', content: '' }] })).toBeNull();
  });

  it('echoes caller ids and mints only the request id', () => {
    expect(parse({ threadId: 't1', runId: 'r1', messages: [user('hi')] })).toEqual({
      threadId: 't1', runId: 'r1', requestId: 'id-1', agentId: undefined, frontendBindToken: undefined, frontendTabId: undefined,
      secretRedacted: false, messages: [{ role: 'user', content: 'hi' }],
    });
  });

  it('mints an absent, empty or non-string thread and run id, in the order thread, run, request', () => {
    for (const body of [{}, { threadId: '', runId: '' }, { threadId: 7, runId: null }]) {
      expect(parse({ ...body, messages: [user('hi')] })).toMatchObject({ threadId: 'id-1', runId: 'id-2', requestId: 'id-3' });
    }
  });

  it('reads the agent id, the tab binding and the redaction flag from forwardedProps only', () => {
    const parsed = parse({ messages: [user('hi')], forwardedProps: { agentId: 'writer', frontendBindToken: 'b'.repeat(256), frontendTabId: 'tab-1', secretRedacted: true, surfaceId: 'ignored' } });
    expect(parsed).toMatchObject({ agentId: 'writer', frontendBindToken: 'b'.repeat(256), frontendTabId: 'tab-1', secretRedacted: true });
    expect(Object.keys(parsed!)).not.toContain('surfaceId');
  });

  it('drops a malformed, empty or oversized forwarded field instead of refusing the run', () => {
    const forwardedProps = { agentId: '', frontendBindToken: 'b'.repeat(257), frontendTabId: 12, secretRedacted: 'true' };
    expect(parse({ messages: [user('hi')], forwardedProps })).toMatchObject({ agentId: undefined, frontendBindToken: undefined, frontendTabId: undefined, secretRedacted: false });
    for (const bad of [null, 'props', 4]) {
      expect(parse({ messages: [user('hi')], forwardedProps: bad })).toMatchObject({ agentId: undefined, secretRedacted: false });
    }
  });
});

it('launch write and read share an allowlist without accepting authority', () => {
  const refs = Array.from({ length: 32 }, (_, i) => String(i));
  const wire = projectAgUiLaunchFields({ contextRef: {
    attachmentIds: ['', 'x'.repeat(513), ...refs, '33rd'], pluginRefIds: ['x'.repeat(512), false],
    model: 'm'.repeat(200), reasoning: 'r'.repeat(201), pageContext: { path: '/allowed' },
    folders: ['folder'], agentPluginState: { plugin: true }, principal: 'other', recovery: 'force', prompt: 'override',
  } });
  expect(Object.keys(wire).sort()).toEqual(['agentPluginState', 'attachmentIds', 'folders', 'model', 'pageContext', 'pluginRefIds', 'reasoning']);
  const readPageContext = ({ value }: { value: unknown }) => (value as { path?: unknown } | null)?.path === '/allowed' ? { path: '/allowed' } : undefined;
  expect(readAgUiLaunchFields({ durable: { launch: { ...wire, owner: 'other' } }, readPageContext })).toEqual({
    attachmentIds: refs, pluginRefIds: ['x'.repeat(512)], model: 'm'.repeat(200), pageContext: { path: '/allowed' },
    folders: ['folder'], agentPluginState: { plugin: true },
  });
  expect(readAgUiLaunchFields({ durable: { launch: { pluginRefIds: 'not-array', model: 12, pageContext: null } }, readPageContext }))
    .toStrictEqual({ pageContext: undefined, folders: undefined, agentPluginState: undefined });
  expect(readAgUiLaunchFields({ durable: { launch: false }, readPageContext })).toStrictEqual({});
});

it.each([undefined, null])('ignores a non-record durable launch envelope (%s)', durable => {
  const pageReads: unknown[] = [];
  expect(readAgUiLaunchFields({ durable, readPageContext: ({ value }) => { pageReads.push(value); return undefined; } })).toEqual({});
  expect(pageReads).toEqual([]);
});

it('does not admit launch fields carried as properties of a function', () => {
  const durable = Object.assign(() => {}, { launch: { model: 'smuggled-model', pageContext: { path: '/private' } } });
  const pageReads: unknown[] = [];
  expect(readAgUiLaunchFields({ durable, readPageContext: ({ value }) => { pageReads.push(value); return undefined; } })).toEqual({});
  expect(pageReads).toEqual([]);
});

it.each([undefined, null])('ignores an absent launch object (%s)', launch => {
  const pageReads: unknown[] = [];
  expect(readAgUiLaunchFields({ durable: { launch }, readPageContext: ({ value }) => { pageReads.push(value); return undefined; } })).toEqual({});
  expect(pageReads).toEqual([]);
});

it('omits empty or wholly invalid reference arrays and retains a bounded reasoning choice', () => {
  expect(readAgUiLaunchFields({ durable: { launch: {
    attachmentIds: [], pluginRefIds: ['', false, 'x'.repeat(513)], reasoning: 'r'.repeat(200),
  } }, readPageContext: () => undefined })).toStrictEqual({
    reasoning: 'r'.repeat(200), pageContext: undefined, folders: undefined, agentPluginState: undefined,
  });
});
