import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { __resetComposerDraftCacheForTests } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { useChatPane } from '../../hooks/useChatPane.hooks.js';

const agents = [{ id: 'codex', name: 'Codex', available: true }];

beforeEach(() => __resetComposerDraftCacheForTests());

function renderOriginPane() {
  const transport = createFakeChatTransport();
  const origins: (string | undefined)[] = [];
  const view = renderHook(() => useChatPane({ transport, agents, runContext: ({ origin }) => { origins.push(origin); return {}; } }));
  return { transport, origins, ...view };
}

it("marks sendPrompt as 'programmatic', even over a typed draft", async () => {
  const { origins, result } = renderOriginPane();
  act(() => result.current.composer.typeDraft!('typed but not sent'));
  await act(() => result.current.sendPrompt('from a button'));
  expect(origins).toEqual(['programmatic']);
});

it('keeps a typed queued message typed through Send now', async () => {
  const { transport, origins, result } = renderOriginPane();
  act(() => result.current.composer.typeDraft!('first'));
  await act(() => result.current.send());
  act(() => result.current.composer.typeDraft!('queued'));
  await act(() => result.current.send());
  transport.fetchRunStatus = async () => 'canceled';
  await act(() => result.current.sendQueuedMessageNow({ id: result.current.queuedMessages[0]!.id }));
  expect(origins).toEqual(['composer', 'composer']);
});

it("keeps a refused typed send 'composer' when it is retried", async () => {
  const { transport, origins, result } = renderOriginPane();
  const start = transport.startRun;
  transport.startRun = vi.fn<typeof start>().mockRejectedValueOnce(new Error('Start refused')).mockImplementation(start);
  act(() => result.current.composer.typeDraft!('typed'));
  await act(() => result.current.send());
  expect(result.current.composer.draft).toBe('typed');
  act(() => result.current.composer.typeDraft!('something new'));
  await act(() => result.current.retrySend());
  expect(origins).toEqual(['composer', 'composer']);
});

it("puts a refused typed message back as 'composer'", async () => {
  const { transport, result } = renderOriginPane();
  transport.startRun = vi.fn<typeof transport.startRun>().mockRejectedValue(new Error('Start refused'));
  act(() => result.current.composer.typeDraft!('typed'));
  await act(() => result.current.send());
  expect(result.current.composer.draft).toBe('typed');
  expect(result.current.composer.readDraftOrigin!()).toBe('composer');
});

it.each([
  { write: 'typeDraft', origin: 'composer' },
  { write: 'setDraft', origin: 'programmatic' },
] as const)("puts a refused queued message back with its own origin ($origin)", async ({ write, origin }) => {
  const { transport, result } = renderOriginPane();
  const start = transport.startRun;
  transport.startRun = vi.fn<typeof start>().mockImplementationOnce(start).mockRejectedValue(new Error('Start refused'));
  act(() => result.current.composer.typeDraft!('first'));
  await act(() => result.current.send());
  act(() => result.current.composer[write]!('queued'));
  await act(() => result.current.send());
  await act(async () => transport.finish());
  expect(result.current.composer.draft).toBe('queued');
  expect(result.current.composer.readDraftOrigin!()).toBe(origin);
});
